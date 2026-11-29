import express, { type ErrorRequestHandler } from 'express';
import { createHash } from 'node:crypto';
import { totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import type { ConnectionSummary } from '../shared/contracts.js';
import { cancelJob, clearFinishedJobs, getJob, getWorkspaceSummary, listJobs, shutdownJobs, startInvestigation, startReplay, withSandboxLock } from './engine/jobs.js';
import { JourneyRecordingSession, launchRecorderBrowser } from './engine/recorder.js';
import { assertSafeOrigin, listFeatureStates, sanitizeError, toConnectionSummary, verifyConnection, type FlagsmithConnection } from './flagsmith/client.js';
import { deleteAllData, deleteJourney, getExperiment, getJourney, listExperiments, listJourneys, updateJourney, createJourney, readScreenshot } from './store.js';
import { connectionInputSchema, experimentInputSchema, investigationInputSchema, journeyInputSchema, recordingStartSchema, recordingStopSchema } from './validation.js';
import { readLocalPlaygroundCredentials } from './playground-config.js';
import { ensureNativePlayground } from './native-playground-runtime.js';
import { checkDockerCompose, checkDockerDaemon } from './runtime-checks.js';
import { auditFlagsmithTools } from './tooling-audit.js';
import { sampleAudienceTraits } from '../shared/audience.js';

const app = express();
const port = Number(process.env.SWITCHBACK_PORT ?? 4174);
const sampleAppUrls = ['http://127.0.0.1:4175/', 'http://127.0.0.1:4176/'] as const;
let activeConnection: FlagsmithConnection | null = null;
let connectionSummary: ConnectionSummary | null = null;
let activeRecording: JourneyRecordingSession | null = null;

app.disable('x-powered-by');
app.use(express.json({ limit: '128kb' }));

app.use((request, response, next) => {
  const expectedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  if (!expectedHosts.has(request.header('host') ?? '')) return response.status(403).json({ error: 'Switchback only accepts requests from its local address.' });
  const origin = request.header('origin');
  if (origin) {
    const allowedOrigins = new Set([
      'http://127.0.0.1:4173',
      'http://localhost:4173',
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
    ]);
    if (!allowedOrigins.has(origin)) return response.status(403).json({ error: 'Cross-origin requests are blocked.' });
  }
  next();
});

const requireConnection: express.RequestHandler = (_request, response, next) => {
  if (!activeConnection || !connectionSummary) return response.status(409).json({ error: 'Connect a verified Flagsmith sandbox first.' });
  next();
};

function validationError(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join(' ');
}

app.get('/health', (_request, response) => response.json({ ready: true, application: 'switchback' }));

app.get('/api/status', (_request, response) => {
  response.json(getWorkspaceSummary(connectionSummary));
});

app.get('/api/playground/status', async (_request, response) => {
  let flagsmithReachable = false;
  let flagsmithVersion: string | null = null;
  try {
    const result = await fetch('http://127.0.0.1:8000/version/', { signal: AbortSignal.timeout(1200) });
    if (result.ok) {
      flagsmithReachable = true;
      const version = await result.json() as { version?: unknown };
      if (typeof version.version === 'string') flagsmithVersion = version.version;
    }
  } catch { /* A missing local Flagsmith process is an expected setup state. */ }

  const localCredentials = readLocalPlaygroundCredentials();
  let sandboxVerified = false;
  let sandboxVerificationError: string | null = null;
  if (flagsmithReachable && localCredentials.credentials) {
    try {
      const verification = await withSandboxLock(() => verifyConnection({
        ...localCredentials.credentials!,
        sandboxAcknowledgement: 'I authorize temporary changes to this isolated environment',
      }));
      sandboxVerified = verification.states.length > 0;
    } catch (error) {
      sandboxVerificationError = sanitizeError(error);
    }
  }

  const sampleAppsReachable = await Promise.all(sampleAppUrls.map(async (url) => {
    try {
      const result = await fetch(url, { signal: AbortSignal.timeout(800), redirect: 'manual' });
      return result.ok;
    } catch { return false; }
  }));

  const compose = checkDockerCompose();
  const daemon = await checkDockerDaemon();
  const dockerComposeAvailable = compose.available;
  const dockerDaemonRunning = daemon.running;
  const usage = getWorkspaceSummary(connectionSummary).resourceUsage;
  const blockers = [
    ...(!flagsmithReachable && !dockerComposeAvailable ? [compose.check === 'timed-out'
      ? 'Switchback timed out checking Docker Compose; its process environment may not resolve the installed plugin.'
      : compose.check === 'missing' ? 'Docker Compose is not installed or not visible to Switchback.'
        : 'Docker Compose was found but its version check failed.'] : []),
    ...(dockerComposeAvailable && compose.check === 'timed-out' ? ['Docker Compose plugin was found, but its 1.2-second version check timed out.'] : []),
    ...(dockerComposeAvailable && compose.check === 'check-failed' ? ['Docker Compose plugin was found, but its version check failed.'] : []),
    ...(!flagsmithReachable ? ['Genuine Flagsmith is not running at http://127.0.0.1:8000.'] : []),
    ...(dockerComposeAvailable && !dockerDaemonRunning && !flagsmithReachable ? [daemon.check === 'no-local-socket'
      ? 'Docker Compose is installed, but no local Docker engine socket is present.'
      : 'Docker Compose is installed, but the local Docker engine socket did not respond.'] : []),
    ...(localCredentials.blocker ? [localCredentials.blocker] : []),
    ...(sandboxVerificationError ? [`Bundled sandbox verification failed: ${sandboxVerificationError}`] : []),
    ...(!sampleAppsReachable[0] ? ['The checkout sample application is not responding on port 4175.'] : []),
    ...(!sampleAppsReachable[1] ? ['The workspace sample application is not responding on port 4176.'] : []),
  ];

  response.json({
    state: flagsmithReachable && sandboxVerified && sampleAppsReachable.every(Boolean) ? 'ready' : 'setup-required',
    flagsmithReachable,
    flagsmithVersion,
    bundledCredentialsConfigured: localCredentials.credentials !== null,
    sandboxVerified,
    sampleAppsReachable,
    dockerComposeAvailable,
    dockerComposeCheck: compose.check,
    dockerComposeVersion: compose.version,
    dockerDaemonRunning,
    dockerDaemonCheck: daemon.check,
    totalMemoryBytes: totalmem(),
    availableDiskBytes: usage.availableDiskBytes,
    blockers,
    checkedAt: new Date().toISOString(),
  });
});

app.post('/api/playground/launch', async (_request, response) => {
  try {
    await ensureNativePlayground();
  } catch (error) {
    return response.status(503).json({ error: sanitizeError(error) });
  }
  const localCredentials = readLocalPlaygroundCredentials();
  if (!localCredentials.credentials) return response.status(409).json({ error: localCredentials.blocker ?? 'The bundled Flagsmith credentials are unavailable.' });
  try {
    const result = await withSandboxLock(() => verifyConnection({
      ...localCredentials.credentials!,
      sandboxAcknowledgement: 'I authorize temporary changes to this isolated environment',
    }));
    const sampleAppsReachable = await Promise.all(sampleAppUrls.map(async (url) => {
      try {
        const appResponse = await fetch(url, { signal: AbortSignal.timeout(1200), redirect: 'manual' });
        return appResponse.ok;
      } catch { return false; }
    }));
    if (!sampleAppsReachable.every(Boolean)) return response.status(409).json({ error: 'The sandbox is verified, but both bundled sample applications must be running before the playground can launch.' });
    activeConnection = result.connection;
    connectionSummary = toConnectionSummary(result.connection, result.states);
    return response.json({ connection: connectionSummary, sampleAppUrls });
  } catch (error) {
    return response.status(422).json({ error: sanitizeError(error) });
  }
});

app.get('/api/recordings/current', (_request, response) => {
  return response.json({ recording: activeRecording?.status() ?? null });
});

app.post('/api/tooling/audit', requireConnection, async (_request, response) => {
  const configured = readLocalPlaygroundCredentials().credentials;
  if (!configured || activeConnection!.environmentKey !== configured.environmentKey || activeConnection!.apiUrl !== 'http://127.0.0.1:8000/api/v1') return response.status(409).json({ error: 'Launch the bundled Flagsmith playground before checking its developer tools.' });
  if (activeRecording || listJobs().some((job) => ['running', 'queued'].includes(job.status))) return response.status(409).json({ error: 'Finish the current recording or investigation before auditing its sandbox.' });
  try { return response.json({ audit: await withSandboxLock(() => auditFlagsmithTools()) }); }
  catch (error) { return response.status(503).json({ error: sanitizeError(error) }); }
});

app.post('/api/recordings/start', async (request, response) => {
  if (activeRecording?.status().active) return response.status(409).json({ error: 'A browser journey is already being recorded.' });
  const parsed = recordingStartSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: validationError(parsed.error) });
  let browser: Awaited<ReturnType<typeof launchRecorderBrowser>> | null = null;
  try {
    browser = await launchRecorderBrowser();
    activeRecording = await JourneyRecordingSession.start(browser, parsed.data, { flagsmithApiUrl: activeConnection?.apiUrl, environmentKey: activeConnection?.environmentKey });
    return response.status(201).json({ recording: activeRecording.status() });
  } catch (error) {
    await browser?.close().catch(() => undefined);
    activeRecording = null;
    return response.status(422).json({ error: sanitizeError(error) });
  }
});

app.post('/api/recordings/stop', async (request, response) => {
  if (!activeRecording) return response.status(409).json({ error: 'There is no active browser recording to stop.' });
  const parsed = recordingStopSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: validationError(parsed.error) });
  try {
    const journey = await activeRecording.stop(parsed.data.successText);
    activeRecording = null;
    return response.status(201).json({ journey });
  } catch (error) {
    return response.status(422).json({ error: sanitizeError(error) });
  }
});

app.post('/api/recordings/cancel', async (_request, response) => {
  if (!activeRecording) return response.status(409).json({ error: 'There is no active browser recording to cancel.' });
  await activeRecording.cancel();
  activeRecording = null;
  return response.json({ cancelled: true });
});

app.get('/api/connection', (_request, response) => {
  response.json({ connection: connectionSummary });
});

app.post('/api/connection/check', async (request, response) => {
  const parsed = connectionInputSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: validationError(parsed.error) });
  try {
    const result = await withSandboxLock(() => verifyConnection(parsed.data));
    activeConnection = result.connection;
    connectionSummary = toConnectionSummary(result.connection, result.states);
    return response.json({ connection: connectionSummary });
  } catch (error) {
    activeConnection = null;
    connectionSummary = null;
    return response.status(422).json({ error: sanitizeError(error) });
  }
});

app.post('/api/connection/disconnect', (_request, response) => {
  activeConnection = null;
  connectionSummary = null;
  response.json({ disconnected: true });
});

app.get('/api/flags', requireConnection, async (_request, response) => {
  try {
    const states = await listFeatureStates(activeConnection!);
    connectionSummary = toConnectionSummary(activeConnection!, states);
    response.json({ connection: connectionSummary, states });
  } catch (error) {
    response.status(502).json({ error: sanitizeError(error) });
  }
});

app.get('/api/journeys', (_request, response) => response.json({ journeys: listJourneys() }));

app.post('/api/journeys', async (request, response) => {
  const parsed = journeyInputSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: validationError(parsed.error) });
  try {
    const origin = await assertSafeOrigin(parsed.data.appUrl);
    if (new URL(parsed.data.appUrl).origin !== origin) return response.status(400).json({ error: 'Application origin validation failed.' });
    const journey = createJourney(parsed.data);
    return response.status(201).json({ journey });
  } catch (error) {
    return response.status(400).json({ error: sanitizeError(error) });
  }
});

app.put('/api/journeys/:id', async (request, response) => {
  const parsed = journeyInputSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: validationError(parsed.error) });
  try {
    const origin = await assertSafeOrigin(parsed.data.appUrl);
    if (new URL(parsed.data.appUrl).origin !== origin) return response.status(400).json({ error: 'Application origin validation failed.' });
    const journey = updateJourney(request.params.id, parsed.data);
    return journey ? response.json({ journey }) : response.status(404).json({ error: 'Journey not found.' });
  } catch (error) {
    return response.status(400).json({ error: sanitizeError(error) });
  }
});

app.delete('/api/journeys/:id', (request, response) => {
  response.json({ deleted: deleteJourney(request.params.id) });
});

app.get('/api/experiments', (request, response) => {
  const investigationId = typeof request.query.investigationId === 'string' ? request.query.investigationId : undefined;
  const journeyId = typeof request.query.journeyId === 'string' ? request.query.journeyId : undefined;
  response.json({ experiments: listExperiments({ investigationId, journeyId }) });
});

app.get('/api/experiments/:id', (request, response) => {
  const experiment = getExperiment(request.params.id);
  if (!experiment) return response.status(404).json({ error: 'Experiment not found.' });
  return response.json({ experiment });
});

app.get('/api/experiments/:id/evidence', (request, response) => {
  const experiment = getExperiment(request.params.id);
  if (!experiment?.screenshotPath) return response.status(404).json({ error: 'No screenshot was captured for this experiment.' });
  const image = readScreenshot(experiment.screenshotPath);
  if (!image) return response.status(404).json({ error: 'The local screenshot is no longer available.' });
  response.setHeader('Content-Type', 'image/png');
  response.setHeader('Cache-Control', 'no-store');
  response.send(image);
});

app.get('/api/jobs', (_request, response) => response.json({ jobs: listJobs() }));

app.get('/api/jobs/:id', (request, response) => {
  const job = getJob(request.params.id);
  return job ? response.json({ job }) : response.status(404).json({ error: 'Run not found.' });
});

app.get('/api/investigations/:id/export', (request, response) => {
  const job = getJob(request.params.id);
  if (job && (job.status === 'queued' || job.status === 'running')) return response.status(409).json({ error: 'Wait for the investigation to finish before exporting its evidence.' });

  const experiments = (job
    ? job.experimentIds.map((id) => getExperiment(id)).filter((experiment) => experiment !== null)
    : listExperiments({ investigationId: request.params.id, limit: 200 }).sort((left, right) => left.startedAt.localeCompare(right.startedAt)));
  if (!job && experiments.length === 0) return response.status(404).json({ error: 'No saved experiment evidence exists for this investigation.' });
  const baselinePassCount = experiments.filter((experiment) => experiment.changedFlags.length === 0 && experiment.status === 'passed').length;
  const candidateFailures = experiments.filter((experiment) => experiment.changedFlags.length > 0 && experiment.status === 'failed');
  const candidateFlags = [...new Set(candidateFailures.flatMap((experiment) => experiment.changedFlags))].sort();
  const fallbackSummary = `Saved records contain ${baselinePassCount} baseline pass${baselinePassCount === 1 ? '' : 'es'} and ${candidateFailures.length} candidate failure${candidateFailures.length === 1 ? '' : 's'}${candidateFlags.length ? ` involving ${candidateFlags.join(', ')}` : ''}. The job-level failure-reduction and workaround-verification results were not persisted, so this export does not mark them complete.`;
  const journey = experiments.length ? getJourney(experiments[0]!.journeyId) : null;
  const report = {
    schemaVersion: 1,
    product: 'Switchback',
    generatedAt: new Date().toISOString(),
    investigation: {
      id: request.params.id,
      type: job?.type ?? 'investigation',
      status: job?.status ?? 'evidence-only',
      startedAt: job?.startedAt ?? experiments[0]!.startedAt,
      finishedAt: job?.finishedAt ?? experiments.at(-1)!.startedAt,
      summary: job?.summary ?? fallbackSummary,
      events: job?.events ?? [],
      reduction: job?.reduction ?? null,
      workaround: job?.workaround ?? null,
      evidenceSource: job ? 'persisted investigation job and experiment records' : 'recovered from persisted experiment records',
    },
    journey: journey ? {
      id: journey.id,
      name: journey.name,
      appOrigin: new URL(journey.appUrl).origin,
      sampleAudience: sampleAudienceTraits(journey.appUrl).switchback_cohort ?? null,
      version: journey.version,
      steps: journey.steps,
    } : null,
    experiments: experiments.map((experiment) => {
      const screenshot = experiment.screenshotPath ? readScreenshot(experiment.screenshotPath) : null;
      const { screenshotPath: _localPath, ...record } = experiment;
      return {
        ...record,
        screenshot: screenshot ? {
          mediaType: 'image/png',
          sha256: createHash('sha256').update(screenshot).digest('hex'),
          base64: screenshot.toString('base64'),
        } : null,
      };
    }),
  };
  const body = JSON.stringify(report, null, 2);
  if (Buffer.byteLength(body) > 32 * 1024 * 1024) return response.status(413).json({ error: 'This evidence bundle is larger than 32 MiB. Export fewer experiment screenshots at a time.' });
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Content-Disposition', `attachment; filename="switchback-investigation-${request.params.id}.json"`);
  response.setHeader('Cache-Control', 'no-store');
  return response.send(body);
});

app.post('/api/jobs/:id/cancel', (request, response) => {
  const cancelled = cancelJob(request.params.id);
  return cancelled ? response.json({ cancelled: true }) : response.status(409).json({ error: 'This run has already finished.' });
});

app.post('/api/experiments/replay', requireConnection, (request, response) => {
  const parsed = experimentInputSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: validationError(parsed.error) });
  const journey = getJourney(parsed.data.journeyId);
  if (!journey) return response.status(404).json({ error: 'Journey not found.' });
  const job = startReplay(activeConnection!, journey, parsed.data);
  return response.status(202).json({ job: getJob(job.id) });
});

app.post('/api/investigations', requireConnection, (request, response) => {
  const parsed = investigationInputSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: validationError(parsed.error) });
  const journey = getJourney(parsed.data.journeyId);
  if (!journey) return response.status(404).json({ error: 'Journey not found.' });
  const job = startInvestigation(activeConnection!, journey, parsed.data);
  return response.status(202).json({ job: getJob(job.id) });
});

app.delete('/api/data', (_request, response) => {
  if (listJobs().some((job) => ['queued', 'running'].includes(job.status))) return response.status(409).json({ error: 'Finish or cancel the active run before deleting evidence.' });
  clearFinishedJobs();
  deleteAllData();
  return response.json({ deleted: true, message: 'Journeys, experiment records, and screenshots were deleted from local storage.' });
});

app.use('/api', (_request, response) => response.status(404).json({ error: 'Unknown Switchback API route.' }));

const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  const status = typeof error?.status === 'number' ? error.status : 500;
  response.status(status).json({ error: sanitizeError(error) });
};
app.use(errorHandler);

const distPath = resolve('dist');
app.use(express.static(distPath, { index: false, fallthrough: true }));
app.get(/^(?!\/api|\/health).*/, (_request, response, next) => {
  // Only this fixed public entry point may traverse a hidden checkout parent
  // (for example a Codex worktree); request-selected hidden files stay blocked.
  response.sendFile(join(distPath, 'index.html'), { dotfiles: 'allow' }, (error) => { if (error) next(); });
});

const server = app.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Switchback API listening on http://127.0.0.1:${port}\n`);
});

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(`Received ${signal}; waiting for sandbox restoration before exit.\n`);
    server.close();
    server.closeAllConnections();
    void (async () => {
      await shutdownJobs();
      await activeRecording?.cancel();
      activeRecording = null;
      server.closeAllConnections();
      process.exit(0);
    })();
  });
}
