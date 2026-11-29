// Acceptance of the newly provisioned database on this prepared Mac. This
// briefly switches only Switchback's managed API and sample configuration,
// preserving the original files and restoring them even on test failure.
import { execFileSync, spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ensureNativePlayground } from '../src/server/native-playground-runtime.ts';

const root = process.cwd();
const config = resolve(root, '.switchback/installation-acceptance');
const originalConfig = process.env.SWITCHBACK_CONFIG_DIR;
const originalData = process.env.SWITCHBACK_DATA_DIR;
const sampleFiles = ['checkout', 'workspace'].map((name) => resolve(root, 'examples', name, '.env.local'));
const originals = await Promise.all(sampleFiles.map((file) => readFile(file)));
const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
async function stopOwned(directory) {
  const marker = JSON.parse(await readFile(resolve(directory, 'native-playground-runtime/flagsmith.pid.json'), 'utf8'));
  if (marker.owner !== 'switchback-native-flagsmith' || !Number.isSafeInteger(marker.pid) || marker.pid < 2) throw new Error('Unrecognised Flagsmith ownership marker.');
  const command = execFileSync('/bin/ps', ['-p', String(marker.pid), '-o', 'command='], { encoding: 'utf8' });
  const workingDirectory = execFileSync('/usr/sbin/lsof', ['-a', '-p', String(marker.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' });
  if (!workingDirectory.split('\n').includes(`n${resolve(root, '.switchback/runtime/flagsmith-v2.295.2/api')}`) || !command.includes('-m gunicorn app.wsgi:application')) throw new Error('The recorded PID no longer belongs to this managed Flagsmith runtime.');
  process.kill(marker.pid, 'SIGTERM');
  for (let attempt = 0; attempt < 50; attempt++) {
    try { process.kill(marker.pid, 0); } catch { return; }
    await wait(200);
  }
  throw new Error('Managed Flagsmith did not stop; no replacement process was started.');
}
const normalStatus = await (await fetch('http://127.0.0.1:4174/api/status')).json();
const { jobs } = await (await fetch('http://127.0.0.1:4174/api/jobs')).json();
const { recording } = await (await fetch('http://127.0.0.1:4174/api/recordings/current')).json();
if (normalStatus.pendingRestore || recording || jobs.some((job) => ['running', 'queued'].includes(job.status))) throw new Error('Finish the normal workspace activity before installation acceptance.');
let switched = false;
try {
  await stopOwned(resolve(root, '.switchback'));
  switched = true;
  process.env.SWITCHBACK_CONFIG_DIR = config;
  process.env.SWITCHBACK_DATA_DIR = config;
  await ensureNativePlayground({ onProgress: console.log });
  const credentials = JSON.parse(await readFile(resolve(config, 'playground-credentials.json'), 'utf8'));
  for (const file of sampleFiles) await writeFile(file, `VITE_FLAGSMITH_API_URL=http://127.0.0.1:8000\nVITE_FLAGSMITH_ENVIRONMENT_KEY=${credentials.environmentKey}\n`, { mode: 0o600 });
  await wait(3000);
  await new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), resolve(root, 'scripts/verify-recorder-ui.mts')], { stdio: 'inherit', env: { ...process.env, SWITCHBACK_VERIFY_FULL_FLOW: '1', SWITCHBACK_RECORD_DEMO: '1' } });
    child.on('error', reject);
    child.on('exit', (code) => code === 0 ? resolveRun() : reject(new Error(`Fresh sandbox UI acceptance exited ${code}.`)));
  });
} finally {
  if (switched) {
    await stopOwned(config).catch((error) => console.error(error.message));
    for (let i = 0; i < sampleFiles.length; i++) await writeFile(sampleFiles[i], originals[i], { mode: 0o600 });
    if (originalConfig === undefined) delete process.env.SWITCHBACK_CONFIG_DIR; else process.env.SWITCHBACK_CONFIG_DIR = originalConfig;
    if (originalData === undefined) delete process.env.SWITCHBACK_DATA_DIR; else process.env.SWITCHBACK_DATA_DIR = originalData;
    await ensureNativePlayground({ onProgress: console.log });
  }
}
