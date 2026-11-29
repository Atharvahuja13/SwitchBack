import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const environment = {
  ...process.env,
  SWITCHBACK_DATA_DIR: process.env.SWITCHBACK_DATA_DIR ?? resolve(projectRoot, '.switchback', 'workspace'),
  SWITCHBACK_CONFIG_DIR: process.env.SWITCHBACK_CONFIG_DIR ?? resolve(projectRoot, '.switchback'),
};
const server = spawn(process.execPath, [
  resolve(projectRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
  'watch',
  resolve(projectRoot, 'src', 'server', 'index.ts'),
], { cwd: projectRoot, env: environment, stdio: 'inherit' });

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    server.kill(signal);
  });
}

server.on('error', (error) => {
  process.stderr.write(`Could not start the Switchback API: ${error.message}\n`);
  process.exitCode = 1;
});
server.on('exit', (code, signal) => {
  if (signal && !stopping) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
