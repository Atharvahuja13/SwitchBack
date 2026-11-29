#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { chmod, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseUrl = 'http://127.0.0.1:8000';
const apiUrl = `${baseUrl}/api/v1`;
const credentialPath = resolve(root, '.switchback/playground-credentials.json');
const cliDir = resolve(root, '.switchback/tooling/flagsmith-cli-v2.0.0');
const cliPath = resolve(cliDir, 'flagsmith');
const outputDir = resolve(root, process.env.SWITCHBACK_TOOLING_OUTPUT_DIR ?? 'outputs/flagsmith-tooling');
const cliTag = 'v2.0.0';
const cliChecksum = 'e20a8318b783781fdb36fd50740e47f203444baecae569f4f206c22c4042ad2f';
const mcpSource = 'https://github.com/Flagsmith/flagsmith.git@v2.295.2#subdirectory=mcp';

function fail(stage, reason) {
  throw Object.assign(new Error(reason), { stage });
}

async function writeBlocker(stage, reason) {
  const blocker = { verification: 'blocked', stage, reason };
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  await chmod(outputDir, 0o700);
  const blockerPath = resolve(outputDir, 'flagsmith-tooling-blocker.json');
  await writeFile(blockerPath, `${JSON.stringify(blocker, null, 2)}\n`, { mode: 0o600 });
  await chmod(blockerPath, 0o600);
  return blocker;
}

async function readCredentials() {
  const stat = await lstat(credentialPath);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) fail('credentials', 'Credential file is not a private regular file.');
  const c = JSON.parse(await readFile(credentialPath, 'utf8'));
  if (c.apiUrl !== baseUrl || !c.environmentKey || !c.managementKey) fail('credentials', 'Local playground credentials are incomplete or target a different API.');
  return c;
}

function officialArchiveForThisMachine() {
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'flagsmith_2.0.0_darwin_arm64.tar.gz';
  fail('cli-platform', `Official CLI ${cliTag} bootstrap is currently verified only for Apple Silicon macOS; detected ${process.platform}/${process.arch}.`);
}

async function downloadBounded(url, limit, stage) {
  let response;
  try { response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'follow' }); }
  catch { fail(stage, 'Official release download failed or timed out.'); }
  if (!response.ok || !response.body) fail(stage, `Official release download returned HTTP ${response.status}.`);
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) { await response.body.cancel(); fail(stage, 'Official release download exceeded the configured size bound.'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

async function ensureCli() {
  const archiveName = officialArchiveForThisMachine();
  const releaseBase = `https://github.com/Flagsmith/flagsmith-cli/releases/download/${cliTag}`;
  let archive;
  try { archive = await readFile(resolve(cliDir, archiveName)); } catch { archive = null; }
  const checksums = await downloadBounded(`${releaseBase}/checksums.txt`, 256 * 1024, 'cli-checksum');
  const listed = checksums.toString('utf8').split(/\r?\n/).find((line) => line.trim().endsWith(`  ${archiveName}`) || line.trim().endsWith(` *${archiveName}`));
  const officialDigest = listed?.trim().split(/\s+/)[0]?.replace(/^\*/, '');
  if (officialDigest !== cliChecksum) fail('cli-checksum', 'Official CLI archive checksum differs from the pinned release digest.');
  if (!archive || createHash('sha256').update(archive).digest('hex') !== officialDigest) archive = await downloadBounded(`${releaseBase}/${archiveName}`, 30 * 1024 * 1024, 'cli-download');
  if (createHash('sha256').update(archive).digest('hex') !== officialDigest) fail('cli-checksum', 'Downloaded official CLI archive did not match its official checksum.');
  await mkdir(cliDir, { recursive: true, mode: 0o700 });
  await chmod(cliDir, 0o700);
  const archivePath = resolve(cliDir, archiveName);
  await writeFile(archivePath, archive, { mode: 0o600 });
  const extract = spawnSync('tar', ['-xzf', archivePath, '-C', cliDir, 'flagsmith'], { encoding: 'utf8', timeout: 15000 });
  if (extract.error || extract.status !== 0) fail('cli-extract', 'Verified CLI archive could not be extracted.');
  await chmod(cliPath, 0o700);
  const version = spawnSync(cliPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
  if (version.status !== 0 || !version.stdout.includes(cliTag)) fail('cli-version', 'Extracted official CLI did not report the pinned release version.');
}

function resolveUvx() {
  const candidates = [
    process.env.SWITCHBACK_UVX,
    ...((process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'uvx'))),
    '/opt/homebrew/bin/uvx',
    '/Library/Frameworks/Python.framework/Versions/3.12/bin/uvx',
  ].filter(Boolean);
  const found = candidates.find((candidate) => {
    const result = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'ignore', 'ignore'] });
    return result.status === 0;
  });
  if (!found) fail('uvx-missing', 'Could not find uvx. Set SWITCHBACK_UVX to its executable path or add uvx to PATH.');
  return found;
}

async function assertPortFree(port) {
  const probe = createServer();
  await new Promise((resolveProbe, rejectProbe) => {
    probe.once('error', () => rejectProbe(Object.assign(new Error('port-busy'), { stage: 'mcp-port' })));
    probe.listen(port, '127.0.0.1', resolveProbe);
  }).catch(() => fail('mcp-port', `Loopback MCP port ${port} is already occupied; no process was started.`));
  await new Promise((resolveClose) => probe.close(resolveClose));
}

async function managementGet(c, path) {
  const response = await fetch(`${apiUrl}${path}`, { headers: { Authorization: `Api-Key ${c.managementKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000), redirect: 'error' });
  if (!response.ok) fail('live-api', `Flagsmith Management API returned HTTP ${response.status}.`);
  return response.json();
}

function cliRun(args, c) {
  const result = spawnSync(cliPath, args, {
    encoding: 'utf8', timeout: 15000,
    env: {
      ...process.env,
      FLAGSMITH_API_URL: baseUrl,
      FLAGSMITH_API_KEY_127_0_0_1_8000: c.managementKey,
      FLAGSMITH_ENVIRONMENT_KEY: c.environmentKey,
      FLAGSMITH_NO_INPUT: '1',
    },
  });
  if (result.error) fail('cli-exec', result.error.code ?? 'Official CLI could not start.');
  if (result.status !== 0) fail('cli-request', 'Official CLI read request failed; sanitized stderr was intentionally not persisted.');
  try { return JSON.parse(result.stdout); } catch { fail('cli-json', 'Official CLI did not return JSON.'); }
}

function normalizeList(value) {
  if (!Array.isArray(value)) fail('cli-shape', 'CLI flag list returned an unsupported shape.');
  return Object.fromEntries(value.map((item) => [String(item.feature ?? item.name), Boolean(item.enabled)]).sort(([a], [b]) => a.localeCompare(b)));
}

function normalizeEvaluation(value) {
  if (!value.flags || typeof value.flags !== 'object') fail('cli-evaluate', 'CLI evaluation returned no flag map.');
  return Object.fromEntries(Object.entries(value.flags).map(([name, state]) => [name, Boolean(state.enabled)]).sort(([a], [b]) => a.localeCompare(b)));
}

function collectFeatureStates(value, found = new Map(), depth = 0) {
  if (depth > 12 || value == null) return found;
  if (Array.isArray(value)) { for (const item of value) collectFeatureStates(item, found, depth + 1); return found; }
  if (typeof value !== 'object') return found;
  const name = value.feature ?? value.feature_name ?? value.name;
  const enabled = typeof value.enabled === 'boolean' ? value.enabled : value.environment_feature_state?.enabled;
  if (typeof name === 'string' && typeof enabled === 'boolean' && /^[a-z][a-z0-9_]*$/.test(name)) found.set(name, enabled);
  for (const child of Object.values(value)) collectFeatureStates(child, found, depth + 1);
  return found;
}

async function mcpRead(c, projectId, environmentId) {
  const port = 18173;
  const origin = `http://127.0.0.1:${port}`;
  await assertPortFree(port);
  const uvxPath = resolveUvx();
  const child = spawn(uvxPath, ['--from', `git+${mcpSource}`, 'flagsmith-mcp'], {
    stdio: 'ignore',
    env: { ...process.env, FLAGSMITH_API_URL: baseUrl, FLAGSMITH_API_TOKEN: c.managementKey, TRANSPORT: 'http', FASTMCP_HOST: '127.0.0.1', FASTMCP_PORT: String(port), MCP_SERVER_URL: origin, LOG_LEVEL: 'ERROR' },
  });
  let childSpawnError = false;
  child.on('error', () => { childSpawnError = true; });
  const childExited = () => childSpawnError || child.exitCode != null || child.signalCode != null;
  const waitForChildExit = (timeoutMs) => new Promise((resolveWait) => {
    if (childExited()) return resolveWait();
    let timer;
    const done = () => { clearTimeout(timer); child.removeListener('exit', done); child.removeListener('error', done); resolveWait(); };
    timer = setTimeout(done, timeoutMs);
    child.once('exit', done);
    child.once('error', done);
  });
  const stopOwnedChild = async () => {
    if (childExited()) return;
    child.kill('SIGTERM');
    await waitForChildExit(2500);
    if (!childExited()) {
      child.kill('SIGKILL');
      await waitForChildExit(2500);
    }
  };
  const onSignal = async (signal) => {
    await stopOwnedChild();
    try { await writeBlocker('terminated', `Verifier received ${signal}; its owned MCP process was stopped.`); } catch { /* Parent still sees the nonzero exit if proof storage is unavailable. */ }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  const onSigint = () => { void onSignal('SIGINT'); };
  const onSigterm = () => { void onSignal('SIGTERM'); };
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);
  let sessionId = null;
  let nextId = 1;
  const waitReady = async () => {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      try { const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(1200) }); if (response.ok) return; } catch { /* Keep waiting for this local verifier process. */ }
      if (childSpawnError || childExited()) fail('mcp-start', 'Official MCP process could not start or exited before becoming healthy.');
      await new Promise((done) => setTimeout(done, 250));
    }
    fail('mcp-start', 'Official MCP HTTP transport did not become healthy within 45 seconds.');
  };
  const request = async (method, params = {}) => {
    const id = nextId++;
    const response = await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: AbortSignal.timeout(45000) });
    if (!response.ok) fail('mcp-http', `Official MCP transport returned HTTP ${response.status} for ${method}.`);
    sessionId = response.headers.get('mcp-session-id') ?? sessionId;
    const text = await response.text();
    const data = text.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
    try { return JSON.parse(data.length ? data.at(-1) : text); } catch { fail('mcp-protocol', `Official MCP returned a non-JSON ${method} response.`); }
  };
  try {
    await waitReady();
    const initialized = await request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'switchback-flagsmith-verifier', version: '1.0.0' } });
    if (initialized.error) fail('mcp-initialize', 'Official MCP server rejected initialization.');
    await fetch(`${origin}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), signal: AbortSignal.timeout(10000) });
    const listed = await request('tools/list');
    const tools = listed.result?.tools ?? [];
    if (!tools.length) fail('mcp-tools-list', 'Official MCP server returned no tools.');
    const selected = tools.find((tool) => tool.name === 'list_project_features');
    if (!selected || selected.annotations?.readOnlyHint !== true) fail('mcp-read', 'Official MCP server did not advertise list_project_features as a read-only tool.');
    const properties = selected.inputSchema?.properties ?? {};
    const required = selected.inputSchema?.required ?? [];
    const args = {};
    for (const key of required) {
      if (key === 'project_pk') args[key] = projectId;
      else fail('mcp-read', 'Official read-only feature-list tool has an unsupported required argument.');
    }
    if ('environment' in properties) args.environment = environmentId;
    const called = await request('tools/call', { name: selected.name, arguments: args });
    if (called.error || called.result?.isError) fail('mcp-read', 'Official MCP read-only feature-list call failed.');
    let parsedStates = new Map();
    const result = called.result;
    const contents = result?.content ?? [];
    const textBlocks = contents.filter((item) => item.type === 'text').map((item) => item.text);
    if (result?.structuredContent) parsedStates = collectFeatureStates(result.structuredContent, parsedStates);
    parsedStates = collectFeatureStates(result, parsedStates);
    for (const block of textBlocks) {
      try { parsedStates = collectFeatureStates(JSON.parse(block), parsedStates); } catch { /* Ignore non-JSON descriptive text. */ }
    }
    if (!parsedStates.size) fail('mcp-read', 'Official MCP feature-list response contained no parseable feature states.');
    return { server: initialized.result?.serverInfo?.name ?? 'unknown', tools: tools.map((tool) => tool.name).sort(), readTool: selected.name, states: Object.fromEntries([...parsedStates.entries()].sort(([a], [b]) => a.localeCompare(b))), contentTypes: result?.content?.map((item) => item.type) ?? [] };
  } catch (error) {
    if (error?.stage) throw error;
    fail('mcp-protocol', 'Official MCP protocol request failed; transport details were not persisted.');
  } finally {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
    await stopOwnedChild();
  }
}

async function main() {
  await ensureCli();
  const c = await readCredentials();
  const environment = await managementGet(c, `/environments/${encodeURIComponent(c.environmentKey)}/`);
  if (/prod|production|live/i.test(environment.name) || !/sandbox|test|development|local|switchback/i.test(environment.name)) fail('sandbox-gate', 'Resolved environment is not clearly a non-production sandbox.');
  const projectId = Number(environment.project);
  const project = await managementGet(c, `/projects/${projectId}/`);
  const listing = await managementGet(c, `/projects/${projectId}/features/?environment=${environment.id}`);
  const features = Array.isArray(listing) ? listing : listing.results;
  const direct = Object.fromEntries(features.filter((x) => x.environment_feature_state).map((x) => [String(x.name), Boolean(x.environment_feature_state.enabled)]).sort(([a], [b]) => a.localeCompare(b)));

  const cliVersion = spawnSync(cliPath, ['--version'], { encoding: 'utf8', timeout: 5000 });
  if (cliVersion.status !== 0 || !cliVersion.stdout.includes(cliTag)) fail('cli-version', 'Pinned official CLI binary did not report the expected release.');
  const cliArgs = ['--api-url', baseUrl, '--project', String(projectId), '--environment', c.environmentKey];
  const cliList = normalizeList(cliRun([...cliArgs, 'flag', 'list', '--json'], c));
  const cliEval = normalizeEvaluation(cliRun([...cliArgs, 'evaluate', '--identity', 'switchback-playground', '--json'], c));
  const cliMatchesApi = JSON.stringify(direct) === JSON.stringify(cliList);
  const cliEvalMatchesApi = JSON.stringify(direct) === JSON.stringify(cliEval);
  const mcp = await mcpRead(c, projectId, Number(environment.id));
  const mcpMatchesApi = JSON.stringify(direct) === JSON.stringify(mcp.states);
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    target: { apiOrigin: baseUrl, environmentName: environment.name, projectName: project.name, flagsmithSourceVersion: 'v2.295.2' },
    directManagementRead: direct,
    cli: { distribution: 'Flagsmith/flagsmith-cli', version: cliTag, commands: ['flag list --json', 'evaluate --identity switchback-playground --json'], flagList: cliList, evaluation: cliEval, listMatchesManagementApi: cliMatchesApi, evaluationMatchesManagementApi: cliEvalMatchesApi },
    mcp: { distribution: 'Flagsmith/flagsmith repository mcp subdirectory', sourceRef: 'v2.295.2', serverName: mcp.server, discoveredToolCount: mcp.tools.length, discoveredTools: mcp.tools, invokedReadOnlyTool: mcp.readTool, contentTypes: mcp.contentTypes, featureStates: mcp.states, matchesManagementApi: mcpMatchesApi },
    credentialsRecorded: false,
    writesPerformed: false,
    restoreRecordPresent: false,
  };
  if (!cliMatchesApi || !cliEvalMatchesApi || !mcpMatchesApi) report.verification = 'mismatch';
  else report.verification = 'passed';
  await mkdir(outputDir, { recursive: true, mode: 0o700 });
  await chmod(outputDir, 0o700);
  const outputPath = resolve(outputDir, 'flagsmith-tooling-proof.json');
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  await chmod(outputPath, 0o600);
  console.log(JSON.stringify({ verification: report.verification, cliVersion: cliTag, cliListMatchesApi: cliMatchesApi, cliEvaluationMatchesApi: cliEvalMatchesApi, mcpTool: mcp.readTool, mcpMatchesApi, discoveredTools: mcp.tools.length, proofPath: outputPath }));
  if (report.verification !== 'passed') process.exitCode = 1;
}

main().catch(async (error) => {
  const stage = error?.stage ?? 'runtime';
  const reason = error?.stage ? error.message : 'Unexpected verifier error; details were not persisted.';
  let safe = { verification: 'blocked', stage, reason };
  try { safe = await writeBlocker(stage, reason); } catch { /* Keep the concise result if local artifact storage is unavailable. */ }
  console.log(JSON.stringify(safe));
  process.exitCode = 1;
});
