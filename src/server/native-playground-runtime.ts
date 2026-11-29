import { execFileSync, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const defaultSource = resolve(projectRoot, '.switchback/runtime/flagsmith-v2.295.2');
const requiredSourceCommit = '5369ece3ff3aefbd021d2496f82a7ce0e9cd04d6';
const startupTimeoutMs = 90_000;
const dependencyTimeoutMs = 30_000;
const maximumNativeStartupMs = startupTimeoutMs + dependencyTimeoutMs * 4;
const healthTimeoutMs = 3_000;
const retryMs = 500;

export type NativePlaygroundProgress = (message: string) => void;
export type NativePlaygroundResult = { status: 'ready' | 'started'; url: 'http://127.0.0.1:8000'; pid?: number };

export class NativePlaygroundError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NativePlaygroundError';
  }
}

export function nativePlaygroundPaths(env: NodeJS.ProcessEnv = process.env) {
  const source = resolve(env.SWITCHBACK_FLAGSMITH_SOURCE_DIR ?? defaultSource);
  const data = resolve(env.SWITCHBACK_DATA_DIR ?? resolve(projectRoot, '.switchback'));
  return {
    source,
    api: resolve(source, 'api'),
    python: resolve(source, 'api/.venv/bin/python'),
    stateDir: resolve(data, 'native-playground-runtime'),
    config: resolve(env.SWITCHBACK_CONFIG_DIR ?? data, 'flagsmith.env'),
    credentials: resolve(env.SWITCHBACK_CONFIG_DIR ?? data, 'playground-credentials.json'),
    postgresData: resolve(env.SWITCHBACK_POSTGRES_DATA_DIR ?? '/opt/homebrew/var/postgresql@15'),
    pgCtl: resolve(env.SWITCHBACK_PG_CTL ?? '/opt/homebrew/opt/postgresql@15/bin/pg_ctl'),
    redisServer: resolve(env.SWITCHBACK_REDIS_SERVER ?? '/opt/homebrew/opt/redis/bin/redis-server'),
    redisCli: resolve(env.SWITCHBACK_REDIS_CLI ?? '/opt/homebrew/opt/redis/bin/redis-cli'),
    redisConfig: resolve(env.SWITCHBACK_REDIS_CONFIG ?? '/opt/homebrew/etc/redis.conf'),
    redisData: resolve(env.SWITCHBACK_REDIS_DATA_DIR ?? '/opt/homebrew/var/db/redis'),
  };
}

/** Parse simple KEY=value files without evaluating shell syntax or expanding variables. */
export function parseEnvironmentFile(contents: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) throw new NativePlaygroundError('The local Flagsmith settings file has an unsupported line.');
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

export function nativeGunicornArgs(): string[] {
  return ['-m', 'gunicorn', 'app.wsgi:application', '--bind', '127.0.0.1:8000', '--workers', '1', '--worker-class', 'gthread', '--threads', '2', '--timeout', '60', '--graceful-timeout', '15', '--access-logfile', '-', '--error-logfile', '-', '--log-level', 'info'];
}

function delay(ms: number) { return new Promise((resolveDelay) => setTimeout(resolveDelay, ms)); }

async function httpHealthy(): Promise<boolean> {
  return new Promise((resolveHealth) => {
    const req = request({ host: '127.0.0.1', port: 8000, path: '/health', method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => resolveHealth(res.statusCode === 200));
    });
    req.setTimeout(healthTimeoutMs, () => { req.destroy(); resolveHealth(false); });
    req.on('error', () => resolveHealth(false));
    req.end();
  });
}

async function tcpReachable(port: number): Promise<boolean> {
  const net = await import('node:net');
  return new Promise((done) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const finish = (value: boolean) => { socket.destroy(); done(value); };
    socket.setTimeout(healthTimeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export type ListenerState = 'empty' | 'expected' | 'unknown' | 'stale';
export type NativeServiceDriver = {
  name: 'PostgreSQL' | 'Redis';
  port: number;
  isHealthy(): Promise<boolean>;
  inspectListener(): Promise<ListenerState>;
  start(): Promise<number>;
  onStarted?(pid: number): Promise<void>;
  waitUntilHealthy(timeoutMs: number): Promise<boolean>;
};

const inProcessServiceStarts = new Map<number, Promise<{ status: 'ready' | 'started'; pid?: number }>>();

/** Small orchestration seam: tests inject listeners, process starts and health probes. */
export async function ensureNativeService(driver: NativeServiceDriver, timeoutMs = dependencyTimeoutMs): Promise<{ status: 'ready' | 'started'; pid?: number }> {
  const inFlight = inProcessServiceStarts.get(driver.port);
  if (inFlight) return inFlight;
  const attempt = (async () => {
    if (await driver.isHealthy()) return { status: 'ready' as const };
    const listener = await driver.inspectListener();
    if (listener === 'unknown') throw new NativePlaygroundError(`${driver.name} port ${driver.port} is occupied by an unrecognised process. It was left untouched; inspect the listener before retrying.`);
    if (listener === 'expected') throw new NativePlaygroundError(`${driver.name} is running from the expected installation but is not responding. It was left untouched; inspect its logs before retrying.`);
    if (listener === 'stale') throw new NativePlaygroundError(`${driver.name} has a stale runtime marker. Its data and marker were left untouched; inspect the recorded PID and service log before retrying.`);
    const pid = await driver.start();
    await driver.onStarted?.(pid);
    if (!(await driver.waitUntilHealthy(timeoutMs))) throw new NativePlaygroundError(`${driver.name} did not become healthy within ${timeoutMs / 1000} seconds. Its data was preserved; inspect the service log before retrying.`);
    return { status: 'started' as const, pid };
  })();
  inProcessServiceStarts.set(driver.port, attempt);
  try { return await attempt; }
  finally { if (inProcessServiceStarts.get(driver.port) === attempt) inProcessServiceStarts.delete(driver.port); }
}

function runFixed(command: string, args: string[], timeout = 2_000): string {
  try { return execFileSync(command, args, { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch { return ''; }
}

function listeningPid(port: number): number | null {
  const out = runFixed('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
  const pid = Number(out.trim().split(/\s+/)[0]);
  return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
}

function writeLogPath(paths: ReturnType<typeof nativePlaygroundPaths>, name: string) {
  return resolve(paths.stateDir, `${name.toLowerCase()}.log`);
}

async function preparePrivateLog(path: string) {
  try {
    const details = await lstat(path);
    if (!details.isFile() || details.isSymbolicLink()) throw new NativePlaygroundError('A native service log path is not a regular file.');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const handle = await open(path, 'a', 0o600);
  await handle.chmod(0o600);
  await handle.close();
}

async function writeServicePid(paths: ReturnType<typeof nativePlaygroundPaths>, name: string, pid: number) {
  const recordPath = resolve(paths.stateDir, `${name.toLowerCase()}.pid.json`);
  const tempPath = `${recordPath}.${process.pid}.tmp`;
  await writeFile(tempPath, JSON.stringify({ owner: 'switchback-native-playground', service: name, pid, createdAt: new Date().toISOString() }), { mode: 0o600 });
  await rename(tempPath, recordPath);
}

function runStartCommand(command: string, args: string[], cwd?: string, timeoutMs = dependencyTimeoutMs + 5_000): Promise<void> {
  return new Promise((resolveStart, rejectStart) => {
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'ignore', 'ignore'] });
    const timer = setTimeout(() => { child.kill('SIGTERM'); rejectStart(new NativePlaygroundError(`Could not start ${command}: startup command timed out.`)); }, timeoutMs);
    child.once('error', () => { clearTimeout(timer); rejectStart(new NativePlaygroundError(`Could not start the configured local service executable: ${command}`)); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolveStart();
      else rejectStart(new NativePlaygroundError(`The local service start command exited with status ${code ?? 'unknown'}.`));
    });
  });
}

function pgService(paths: ReturnType<typeof nativePlaygroundPaths>): NativeServiceDriver {
  const pidFile = resolve(paths.postgresData, 'postmaster.pid');
  return {
    name: 'PostgreSQL', port: 55432,
    isHealthy: async () => {
      if (!(await tcpReachable(55432))) return false;
      const listener = listeningPid(55432);
      const status = runFixed(paths.pgCtl, ['-D', paths.postgresData, 'status']);
      const match = status.match(/PID:\s*(\d+)/i);
      return Boolean(listener && match && listener === Number(match[1]));
    },
    inspectListener: async () => {
      const listener = listeningPid(55432);
      const status = runFixed(paths.pgCtl, ['-D', paths.postgresData, 'status']);
      const dataPid = status.match(/PID:\s*(\d+)/i)?.[1];
      if (dataPid) return !listener || listener === Number(dataPid) ? 'expected' : 'unknown';
      if (listener || await tcpReachable(55432)) return 'unknown';
      try {
        const marker = (await readFile(pidFile, 'utf8')).split(/\r?\n/);
        const pid = Number(marker[0]);
        if (!Number.isSafeInteger(pid) || pid < 2 || marker[1] !== paths.postgresData || marker[3] !== '55432') return 'stale';
        if (await pidIsAlive(pid)) return 'stale';
        // PostgreSQL performs its own stale-lock checks during start. Never
        // remove its marker ourselves, or interfere with a live PID.
        return 'empty';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'empty';
        return 'stale';
      }
    },
    start: async () => {
      await preparePrivateLog(writeLogPath(paths, 'postgresql'));
      await runStartCommand(paths.pgCtl, ['-D', paths.postgresData, '-l', writeLogPath(paths, 'postgresql'), '-o', '-p 55432 -c listen_addresses=127.0.0.1 -c max_connections=30 -c shared_buffers=64MB', '-w', '-t', String(dependencyTimeoutMs / 1000), 'start']);
      const pid = Number((await readFile(pidFile, 'utf8')).split(/\r?\n/, 1)[0]);
      if (!Number.isSafeInteger(pid) || pid < 2) throw new NativePlaygroundError('PostgreSQL reported startup but its existing data directory has no valid postmaster PID. The data directory was left untouched.');
      return pid;
    },
    onStarted: (pid) => writeServicePid(paths, 'postgresql', pid),
    waitUntilHealthy: (timeout) => waitFor(async () => (await tcpReachable(55432)) && (await pgService(paths).isHealthy()), timeout),
  };
}

function redisService(paths: ReturnType<typeof nativePlaygroundPaths>): NativeServiceDriver {
  const expectedInfo = (): string => runFixed(paths.redisCli, ['-h', '127.0.0.1', '-p', '6379', '--raw', 'INFO', 'server']);
  const executable = resolve(paths.redisServer);
  return {
    name: 'Redis', port: 6379,
    isHealthy: async () => {
      const info = expectedInfo();
      return info.includes(`executable:${executable}`) && info.includes(`config_file:${paths.redisConfig}`)
        && info.includes(`process_id:${listeningPid(6379)}`)
        && runFixed(paths.redisCli, ['-h', '127.0.0.1', '-p', '6379', 'PING']).trim() === 'PONG'
        && redisConfigMatches(paths);
    },
    inspectListener: async () => {
      const listener = listeningPid(6379);
      if (!listener) return await tcpReachable(6379) ? 'unknown' : 'empty';
      const info = expectedInfo();
      return info.includes(`process_id:${listener}`) && info.includes(`executable:${executable}`) && info.includes(`config_file:${paths.redisConfig}`) ? 'expected' : 'unknown';
    },
    start: async () => {
      await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
      await preparePrivateLog(writeLogPath(paths, 'redis'));
      const log = await open(writeLogPath(paths, 'redis'), 'a', 0o600);
      const child = spawn(paths.redisServer, [paths.redisConfig, '--daemonize', 'no', '--bind', '127.0.0.1', '--port', '6379', '--dir', paths.redisData, '--maxmemory', '256mb'], { detached: true, stdio: ['ignore', log.fd, log.fd] });
      await log.close();
      if (!child.pid) throw new NativePlaygroundError('Redis could not be started from the verified local configuration.');
      child.unref();
      return child.pid;
    },
    onStarted: (pid) => writeServicePid(paths, 'redis', pid),
    waitUntilHealthy: (timeout) => waitFor(() => redisService(paths).isHealthy(), timeout),
  };
}

function redisConfigMatches(paths: ReturnType<typeof nativePlaygroundPaths>): boolean {
  const raw = runFixed(paths.redisCli, ['-h', '127.0.0.1', '-p', '6379', '--raw', 'CONFIG', 'GET', 'bind', 'port', 'dir']);
  const lines = raw.trim().split(/\r?\n/);
  const values = new Map<string, string>();
  for (let i = 0; i + 1 < lines.length; i += 2) values.set(lines[i], lines[i + 1]);
  const bindAddresses = (values.get('bind') ?? '').split(/\s+/);
  return bindAddresses.includes('127.0.0.1') && !bindAddresses.includes('0.0.0.0')
    && values.get('port') === '6379'
    && resolve(values.get('dir') ?? '') === paths.redisData;
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await delay(retryMs);
  }
  return check();
}

export async function ensureNativeDependencies(paths: ReturnType<typeof nativePlaygroundPaths>, progress: NativePlaygroundProgress) {
  await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
  const state = await lstat(paths.stateDir);
  if (!state.isDirectory() || state.isSymbolicLink()) throw new NativePlaygroundError('The native runtime state path must be a real private directory.');
  await chmod(paths.stateDir, 0o700);
  for (const driver of [pgService(paths), redisService(paths)]) {
    progress(`${driver.name}: checking local service…`);
    const result = await ensureNativeService(driver);
    if (result.status === 'started') progress(`${driver.name}: started and healthy.`);
    else progress(`${driver.name}: already healthy.`);
  }
}

async function checkFiles() {
  const paths = nativePlaygroundPaths();
  try {
    await Promise.all([access(paths.python, constants.X_OK), access(resolve(paths.api, 'manage.py')), access(paths.config), access(paths.credentials), access(paths.pgCtl, constants.X_OK), access(paths.redisServer, constants.X_OK), access(paths.redisCli, constants.X_OK), access(paths.redisConfig), access(paths.postgresData), access(paths.redisData)]);
    const commit = execFileSync('git', ['-C', paths.source, 'rev-parse', 'HEAD'], { encoding: 'utf8', timeout: 10_000 }).trim();
    if (commit !== requiredSourceCommit) throw new Error('unexpected source revision');
    for (const file of [paths.config, paths.credentials]) {
      const details = await lstat(file);
      if (!details.isFile() || details.isSymbolicLink() || (details.mode & 0o077) !== 0) throw new Error('unsafe local config');
    }
    if ((await readFile(resolve(paths.postgresData, 'PG_VERSION'), 'utf8')).trim() !== '15') throw new Error('unexpected PostgreSQL data version');
    const redisConfig = await lstat(paths.redisConfig);
    if (!redisConfig.isFile() || redisConfig.isSymbolicLink()) throw new Error('unsafe Redis config');
    for (const dir of [paths.postgresData, paths.redisData]) {
      const details = await lstat(dir);
      if (!details.isDirectory() || details.isSymbolicLink()) throw new Error('unsafe database directory');
      if (process.getuid && details.uid !== process.getuid()) throw new Error('database directory is owned by another account');
    }
  } catch {
    throw new NativePlaygroundError(`The native playground runtime is incomplete. It requires Flagsmith commit ${requiredSourceCommit} at ${paths.source}, the existing owner-only settings and credentials under ${dirname(paths.config)}, PostgreSQL 15 data at ${paths.postgresData} with ${paths.pgCtl}, and Redis configuration ${paths.redisConfig}, data at ${paths.redisData}, and executables ${paths.redisServer} / ${paths.redisCli}. Restore those existing resources or set the matching SWITCHBACK_* path variables; no source, runtime or credentials are downloaded or created.`);
  }
  return paths;
}

async function pidIsAlive(pid: number): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid < 2) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

async function readOwnedPid(pidPath: string): Promise<number | null> {
  try {
    const parsed = JSON.parse(await readFile(pidPath, 'utf8')) as { pid?: number; owner?: string };
    if (parsed.owner !== 'switchback-native-flagsmith' || typeof parsed.pid !== 'number') return null;
    return await pidIsAlive(parsed.pid) ? parsed.pid : null;
  } catch { return null; }
}

async function writePidAtomically(pidPath: string, pid: number) {
  const temp = `${pidPath}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify({ owner: 'switchback-native-flagsmith', pid, writtenAt: new Date().toISOString() }), { mode: 0o600 });
  await rename(temp, pidPath);
}

/**
 * Reuse the genuine local Flagsmith installation. This function never migrates or
 * resets its database, never installs packages, and never signals an unknown PID.
 */
export async function ensureNativePlayground(options: { onProgress?: NativePlaygroundProgress } = {}): Promise<NativePlaygroundResult> {
  const progress = options.onProgress ?? (() => undefined);
  const paths = await checkFiles();
  await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
  const lockPath = resolve(paths.stateDir, 'startup.lock');
  const pidPath = resolve(paths.stateDir, 'flagsmith.pid.json');
  const logPath = resolve(paths.stateDir, 'flagsmith.log');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    try {
      const stat = await lstat(lockPath);
      const current = JSON.parse(await readFile(lockPath, 'utf8')) as { pid?: number; owner?: string };
      const ownerAlive = current.owner === 'switchback-native-playground-lock' && typeof current.pid === 'number' && await pidIsAlive(current.pid);
      if (!ownerAlive && Date.now() - stat.mtimeMs > maximumNativeStartupMs + 5_000) await rm(lockPath, { force: true });
    } catch { /* A concurrent starter may have removed the stale lock. */ }
    try { lock = await open(lockPath, 'wx', 0o600); }
    catch { lock = undefined; }
    if (lock) {
      // This caller recovered a stale lock and proceeds through the normal owner path.
    } else {
    const deadline = Date.now() + maximumNativeStartupMs;
    while (Date.now() < deadline) {
      if (await httpHealthy() && await pgService(paths).isHealthy() && await redisService(paths).isHealthy()) return { status: 'ready', url: 'http://127.0.0.1:8000' };
      await delay(retryMs);
    }
    throw new NativePlaygroundError('Another Switchback startup is still holding the native Flagsmith startup lock. Check the local startup log before retrying.');
    }
  }

  try {
    await lock.writeFile(JSON.stringify({ owner: 'switchback-native-playground-lock', pid: process.pid, createdAt: new Date().toISOString() }));
    await ensureNativeDependencies(paths, progress);
    if (await httpHealthy()) { progress('The local Flagsmith API is already healthy.'); return { status: 'ready', url: 'http://127.0.0.1:8000' }; }
    const recordedPid = await readOwnedPid(pidPath);
    if (recordedPid !== null) {
      const deadline = Date.now() + startupTimeoutMs;
      while (Date.now() < deadline) {
        if (await httpHealthy()) return { status: 'ready', url: 'http://127.0.0.1:8000', pid: recordedPid };
        if (!(await pidIsAlive(recordedPid))) break;
        await delay(retryMs);
      }
      if (await pidIsAlive(recordedPid)) throw new NativePlaygroundError(`The Switchback-managed Flagsmith process (PID ${recordedPid}) is alive but its health endpoint did not become ready. See ${logPath}.`);
    }

    progress('Starting the pinned native Flagsmith API with one local worker…');
    const localSettings = parseEnvironmentFile(await readFile(paths.config, 'utf8'));
    const username = process.env.USER ?? process.env.LOGNAME;
    if (!username || !/^[A-Za-z0-9_.-]+$/.test(username)) throw new NativePlaygroundError('Could not determine a safe local PostgreSQL username. Set USER to the account that owns the existing Flagsmith database.');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...localSettings,
      DJANGO_SETTINGS_MODULE: 'app.settings.production',
      DJANGO_ALLOWED_HOSTS: '127.0.0.1,localhost',
      DJANGO_SECRET_KEY: localSettings.SWITCHBACK_DJANGO_SECRET_KEY,
      DATABASE_URL: `postgresql://${encodeURIComponent(username)}@127.0.0.1:55432/${encodeURIComponent(localSettings.SWITCHBACK_POSTGRES_DATABASE ?? 'flagsmith')}`,
      PGGSSENCMODE: 'disable',
      GUNICORN_WORKERS: '1',
      GUNICORN_THREADS: '2',
      PORT: '8000',
    };
    if (!env.DJANGO_SECRET_KEY) throw new NativePlaygroundError('The existing Flagsmith settings file is missing its Django secret. Restore the owner-only settings file; credentials will not be generated by this helper.');

    const log = await open(logPath, 'a', 0o600);
    const child = spawn(paths.python, nativeGunicornArgs(), { cwd: paths.api, env, detached: true, stdio: ['ignore', log.fd, log.fd] });
    await log.close();
    if (!child.pid) throw new NativePlaygroundError('The native Flagsmith process could not be started.');
    await writePidAtomically(pidPath, child.pid);
    child.unref();
    const deadline = Date.now() + startupTimeoutMs;
    while (Date.now() < deadline) {
      if (await httpHealthy()) { progress('The local Flagsmith API is ready.'); return { status: 'started', url: 'http://127.0.0.1:8000', pid: child.pid }; }
      if (!(await pidIsAlive(child.pid))) break;
      await delay(retryMs);
    }
    throw new NativePlaygroundError(`Flagsmith did not become healthy within ${startupTimeoutMs / 1000} seconds. Review ${logPath}; the database was not reset or migrated.`);
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
  }
}
