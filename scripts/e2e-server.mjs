import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const root = process.cwd();
const data = await mkdtemp(resolve(tmpdir(), 'switchback-e2e-'));
// Exercise the same public routing from a hidden checkout parent as well.
const checkout = resolve(data, '.checkout');
await mkdir(checkout);
await cp(resolve(root, 'dist'), resolve(checkout, 'dist'), { recursive: true });
const server = spawn(process.execPath, [resolve(root, 'node_modules/tsx/dist/cli.mjs'), resolve(root, 'src/server/index.ts')], {
  cwd: checkout,
  env: { ...process.env, SWITCHBACK_PORT: '4194', SWITCHBACK_DATA_DIR: data, SWITCHBACK_CONFIG_DIR: resolve(root, '.switchback') },
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', async (code) => { await rm(data, { recursive: true, force: true }); process.exitCode = code ?? 0; });
