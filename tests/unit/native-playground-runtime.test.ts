import { describe, expect, it, vi } from 'vitest';
import { ensureNativeService, NativeServiceDriver, nativeGunicornArgs, nativePlaygroundPaths, parseEnvironmentFile } from '../../src/server/native-playground-runtime';

describe('native playground runtime configuration', () => {
  it('parses simple environment assignments without evaluating shell syntax', () => {
    expect(parseEnvironmentFile('# local settings\nTOKEN="value here"\nEMPTY=\n')).toEqual({ TOKEN: 'value here', EMPTY: '' });
  });

  it('keeps shell expressions as inert text rather than evaluating them', () => {
    expect(parseEnvironmentFile('TOKEN=$(touch /tmp/should-not-exist)')).toEqual({ TOKEN: '$(touch /tmp/should-not-exist)' });
  });

  it('pins runtime paths to the configured source and data directories', () => {
    const paths = nativePlaygroundPaths({ SWITCHBACK_FLAGSMITH_SOURCE_DIR: '/tmp/pinned', SWITCHBACK_DATA_DIR: '/tmp/data' });
    expect(paths.api).toBe('/tmp/pinned/api');
    expect(paths.python).toBe('/tmp/pinned/api/.venv/bin/python');
    expect(paths.stateDir).toBe('/tmp/data/native-playground-runtime');
  });

  it('uses bounded single-worker loopback Gunicorn arguments', () => {
    const args = nativeGunicornArgs();
    expect(args).toContain('127.0.0.1:8000');
    expect(args).toContain('--workers');
    expect(args[args.indexOf('--workers') + 1]).toBe('1');
    expect(args[args.indexOf('--threads') + 1]).toBe('2');
    expect(args.join(' ')).not.toMatch(/0\.0\.0\.0|shell/i);
  });

  it('reuses an already healthy service without spawning a process', async () => {
    const driver = mockDriver({ healthy: true });
    await expect(ensureNativeService(driver)).resolves.toEqual({ status: 'ready' });
    expect(driver.start).not.toHaveBeenCalled();
  });

  it('refuses to claim an unknown listener and never starts over it', async () => {
    const driver = mockDriver({ listener: 'unknown' });
    await expect(ensureNativeService(driver)).rejects.toThrow(/occupied by an unrecognised process/);
    expect(driver.start).not.toHaveBeenCalled();
  });

  it('starts the existing service only when its port is empty and waits for health', async () => {
    const driver = mockDriver({ pid: 43210 });
    await expect(ensureNativeService(driver)).resolves.toEqual({ status: 'started', pid: 43210 });
    expect(driver.start).toHaveBeenCalledOnce();
    expect(driver.waitUntilHealthy).toHaveBeenCalledWith(30_000);
  });

  it('reports bounded startup timeout while preserving the service process', async () => {
    const driver = mockDriver({ ready: false });
    await expect(ensureNativeService(driver, 25)).rejects.toThrow(/did not become healthy within 0\.025 seconds/);
    expect(driver.start).toHaveBeenCalledOnce();
  });

  it('serialises concurrent callers so a stopped service starts once', async () => {
    const driver = mockDriver();
    let release!: () => void;
    driver.start.mockImplementation(() => new Promise<number>((resolve) => {
      release = () => resolve(9876);
    }));
    const first = ensureNativeService(driver);
    const second = ensureNativeService(driver);
    while (!driver.start.mock.calls.length) await new Promise((resolve) => setTimeout(resolve, 0));
    expect(driver.start).toHaveBeenCalledOnce();
    release();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { status: 'started', pid: 9876 },
      { status: 'started', pid: 9876 },
    ]);
  });
});

function mockDriver(options: { healthy?: boolean; listener?: 'empty' | 'expected' | 'unknown'; pid?: number; ready?: boolean } = {}) {
  return {
    name: 'PostgreSQL' as const,
    port: Math.floor(Math.random() * 20_000) + 30_000,
    isHealthy: vi.fn(async () => options.healthy ?? false),
    inspectListener: vi.fn(async () => options.listener ?? 'empty'),
    start: vi.fn(async () => options.pid ?? 12345),
    waitUntilHealthy: vi.fn(async () => options.ready ?? true),
  } satisfies NativeServiceDriver & {
    isHealthy: ReturnType<typeof vi.fn>;
    inspectListener: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    waitUntilHealthy: ReturnType<typeof vi.fn>;
  };
}
