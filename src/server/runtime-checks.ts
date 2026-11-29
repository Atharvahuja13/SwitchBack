import { accessSync, constants, statSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

export type DockerComposeCheck = 'available' | 'missing' | 'timed-out' | 'check-failed';
export type DockerDaemonCheck = 'responding' | 'no-local-socket' | 'not-responding';

export function checkDockerCompose(): { available: boolean; check: DockerComposeCheck; version: string | null } {
  const configDir = process.env.DOCKER_CONFIG ? resolve(process.env.DOCKER_CONFIG) : join(homedir(), '.docker');
  const candidates = [
    process.env.DOCKER_COMPOSE_PLUGIN,
    join(configDir, 'cli-plugins', 'docker-compose'),
    '/usr/local/lib/docker/cli-plugins/docker-compose',
    '/usr/lib/docker/cli-plugins/docker-compose',
    '/opt/homebrew/lib/docker/cli-plugins/docker-compose',
  ].filter((candidate): candidate is string => Boolean(candidate));
  const plugin = candidates.find((candidate) => {
    try { accessSync(candidate, constants.X_OK); return statSync(candidate).isFile(); } catch { return false; }
  });
  const result = plugin
    ? spawnSync(plugin, ['version'], { encoding: 'utf8', timeout: 1200 })
    : spawnSync('docker', ['compose', 'version'], { encoding: 'utf8', timeout: 1200 });
  const errorCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const version = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.match(/Docker Compose version\s+([^\s]+)/i)?.[1] ?? null;
  if (result.status === 0) return { available: true, check: 'available', version };
  if (errorCode === 'ETIMEDOUT') return { available: Boolean(plugin), check: 'timed-out', version: null };
  if (plugin) return { available: true, check: 'check-failed', version: null };
  if (errorCode === 'ENOENT' || !plugin && result.status !== 0) return { available: false, check: 'missing', version: null };
  return { available: false, check: 'check-failed', version: null };
}

async function pingDockerSocket(socketPath: string): Promise<boolean> {
  return new Promise((resolvePing) => {
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      resolvePing(value);
    };
    const req = request({ socketPath, path: '/_ping', method: 'GET' }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { body += chunk; });
      response.on('end', () => finish(response.statusCode === 200 && body.trim() === 'OK'));
    });
    req.setTimeout(700, () => { req.destroy(); finish(false); });
    req.on('error', () => finish(false));
    req.end();
  });
}

export async function checkDockerDaemon(): Promise<{ running: boolean; check: DockerDaemonCheck }> {
  const configuredHost = process.env.DOCKER_HOST;
  const configuredSocket = configuredHost?.startsWith('unix://') ? configuredHost.slice('unix://'.length) : null;
  const socketPaths = [
    configuredSocket,
    '/var/run/docker.sock',
    join(homedir(), '.docker', 'run', 'docker.sock'),
    join(homedir(), '.colima', 'default', 'docker.sock'),
    join(homedir(), '.orbstack', 'run', 'docker.sock'),
  ].filter((path): path is string => Boolean(path));
  const availableSockets = [...new Set(socketPaths)].filter((path) => {
    try { return statSync(path).isSocket(); } catch { return false; }
  });
  if (availableSockets.length === 0) return { running: false, check: 'no-local-socket' };
  for (const socketPath of availableSockets) {
    if (await pingDockerSocket(socketPath)) return { running: true, check: 'responding' };
  }
  return { running: false, check: 'not-responding' };
}
