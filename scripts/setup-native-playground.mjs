#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, chmod, lstat, mkdir, readFile, statfs, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureNativeDependencies, ensureNativePlayground, nativePlaygroundPaths, parseEnvironmentFile } from '../src/server/native-playground-runtime.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.env.SWITCHBACK_CONFIG_DIR ??= resolve(root, '.switchback');
process.env.SWITCHBACK_DATA_DIR ??= process.env.SWITCHBACK_CONFIG_DIR;
const paths = nativePlaygroundPaths();
const progress = (text) => console.log(text);
const exists = async (path) => access(path).then(() => true, () => false);
const run = (command, args, options = {}) => new Promise((resolveRun, reject) => {
  const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options });
  child.on('error', reject);
  child.on('exit', (code) => code === 0 ? resolveRun() : reject(new Error(`${command} exited with status ${code}.`)));
});

try {
  await mkdir(process.env.SWITCHBACK_CONFIG_DIR, { recursive: true, mode: 0o700 });
  await chmod(process.env.SWITCHBACK_CONFIG_DIR, 0o700);
  const space = await statfs(process.env.SWITCHBACK_CONFIG_DIR);
  if (space.bavail * space.bsize < 1024 ** 3) throw new Error('Free at least 1 GiB before preparing the native runtime. No files were removed.');
  for (const path of [paths.pgCtl, paths.redisServer, paths.redisCli]) {
    if (!(await exists(path))) throw new Error('Install PostgreSQL 15 and Redis first (on Apple Silicon: brew install postgresql@15 redis). Then run setup again.');
  }
  if (!(await exists(resolve(paths.postgresData, 'PG_VERSION')))) {
    if (await exists(paths.postgresData)) throw new Error('An uninitialised PostgreSQL directory already exists. It was left untouched.');
    await run(resolve(dirname(paths.pgCtl), 'initdb'), ['-D', paths.postgresData, '--auth-local=trust', '--auth-host=trust']);
  }
  await mkdir(paths.redisData, { recursive: true });
  if (!(await exists(paths.redisConfig))) {
    await mkdir(dirname(paths.redisConfig), { recursive: true });
    await writeFile(paths.redisConfig, `bind 127.0.0.1\nprotected-mode yes\nport 6379\ndir ${paths.redisData}\nmaxmemory 256mb\nappendonly yes\n`, { flag: 'wx', mode: 0o600 });
  }
  if (!(await exists(paths.source))) {
    await mkdir(dirname(paths.source), { recursive: true });
    progress('Downloading the pinned official Flagsmith API source…');
    await run('git', ['clone', '--depth', '1', '--filter=blob:none', '--sparse', '--branch', 'v2.295.2', 'https://github.com/Flagsmith/flagsmith.git', paths.source]);
    await run('git', ['-C', paths.source, 'sparse-checkout', 'set', 'api']);
  }
  // Check the source revision before executing any upstream code.
  if (execFileSync('git', ['-C', paths.source, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10000 }).trim() !== '5369ece3ff3aefbd021d2496f82a7ce0e9cd04d6') throw new Error('The Flagsmith source revision differs from the pinned release.');
  await run('git', ['-C', paths.source, 'diff', '--exit-code', '5369ece3ff3aefbd021d2496f82a7ce0e9cd04d6', '--', 'api']);
  // Reconcile the lock even when Python already exists: an interrupted install
  // can leave a virtual environment with only some of its dependencies.
  progress('Checking the locked production dependencies…');
  await run(process.env.SWITCHBACK_UV ?? 'uv', ['sync', '--no-config', '--frozen', '--no-dev', '--no-install-project', '--no-cache', '--python', process.env.SWITCHBACK_PYTHON ?? 'python3.12'], { cwd: paths.api });
  if (!(await exists(paths.config))) {
    const secret = () => randomBytes(32).toString('hex');
    const database = process.env.SWITCHBACK_POSTGRES_DATABASE ?? 'switchback_flagsmith';
    if (!/^switchback_[a-z0-9_]+$/.test(database)) throw new Error('Use a dedicated database name beginning with switchback_.');
    await writeFile(paths.config, `SWITCHBACK_DJANGO_SECRET_KEY=${secret()}\nWAREHOUSE_CREDENTIALS_SECRET=${secret()}\nSWITCHBACK_POSTGRES_DATABASE=${database}\nTASK_RUN_METHOD=SYNCHRONOUSLY\n`, { flag: 'wx', mode: 0o600 });
  }
  const configStat = await lstat(paths.config);
  if (!configStat.isFile() || configStat.isSymbolicLink() || (configStat.mode & 0o077) !== 0) throw new Error('The Flagsmith settings file must be a private, regular owner-only file.');
  await ensureNativeDependencies(paths, progress);
  const settings = parseEnvironmentFile(await readFile(paths.config, 'utf8'));
  if (!(await exists(paths.credentials))) {
    const username = process.env.USER;
    if (!username || !/^[A-Za-z0-9_.-]+$/.test(username)) throw new Error('Cannot determine the local database owner.');
    const database = settings.SWITCHBACK_POSTGRES_DATABASE;
    if (!database || !/^switchback_[a-z0-9_]+$/.test(database)) throw new Error('Automatic provisioning requires a new dedicated switchback_ database. Existing configuration was preserved.');
    progress('Provisioning a dedicated database, upstream schema and genuine Flagsmith sandbox…');
    await run(paths.python, [resolve(root, 'scripts/provision-flagsmith.py')], { cwd: paths.api, env: {
      ...process.env, ...settings,
      DJANGO_SETTINGS_MODULE: 'app.settings.production',
      DJANGO_SECRET_KEY: settings.SWITCHBACK_DJANGO_SECRET_KEY,
      DJANGO_ALLOWED_HOSTS: '127.0.0.1,localhost',
      DATABASE_URL: `postgresql://${encodeURIComponent(username)}@127.0.0.1:55432/${database}`,
      PGGSSENCMODE: 'disable',
    } });
  }
  const credentials = JSON.parse(await readFile(paths.credentials, 'utf8'));
  await run(process.execPath, [resolve(root, 'scripts/configure-audiences.mjs')]);
  // Only the public client environment key is delivered to the sample browsers.
  if (process.env.SWITCHBACK_SETUP_SKIP_SAMPLE_CONFIG !== '1') {
    for (const sample of ['checkout', 'workspace']) {
      await writeFile(resolve(root, 'examples', sample, '.env.local'), `VITE_FLAGSMITH_API_URL=http://127.0.0.1:8000\nVITE_FLAGSMITH_ENVIRONMENT_KEY=${credentials.environmentKey}\n`, { mode: 0o600 });
    }
  }
  if (process.env.SWITCHBACK_SETUP_PROVISION_ONLY !== '1') await ensureNativePlayground({ onProgress: progress });
  progress('Native setup complete. Run npm run dev, open http://127.0.0.1:4173 and launch the playground.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Native setup failed.');
  process.exitCode = 1;
}
