import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativePlaygroundPaths, parseEnvironmentFile } from '../src/server/native-playground-runtime.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.env.SWITCHBACK_CONFIG_DIR ??= resolve(root, '.switchback');
const paths = nativePlaygroundPaths();
const settings = parseEnvironmentFile(await readFile(paths.config, 'utf8'));
const username = process.env.USER;
if (!username || !/^[A-Za-z0-9_.-]+$/.test(username)) throw new Error('Cannot identify the local database owner.');
const database = settings.SWITCHBACK_POSTGRES_DATABASE ?? 'flagsmith';
await new Promise((done, reject) => {
  const child = spawn(paths.python, [resolve(root, 'scripts/configure-audiences.py')], { cwd: paths.api, stdio: 'inherit', env: {
    ...process.env, ...settings,
    DJANGO_SETTINGS_MODULE: 'app.settings.production',
    DJANGO_SECRET_KEY: settings.SWITCHBACK_DJANGO_SECRET_KEY,
    DATABASE_URL: `postgresql://${encodeURIComponent(username)}@127.0.0.1:55432/${encodeURIComponent(database)}`,
    PGGSSENCMODE: 'disable',
  } });
  child.on('error', reject);
  child.on('exit', (code) => code === 0 ? done() : reject(new Error(`Audience setup exited ${code}.`)));
});
