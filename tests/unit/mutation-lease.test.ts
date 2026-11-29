import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearMutationLease, createMutationLease, readMutationLease, type MutationLease } from '../../src/server/flagsmith/mutation-lease.js';

const directories: string[] = [];
function temporaryPath() {
  const directory = mkdtempSync(join(tmpdir(), 'switchback-lease-test-'));
  directories.push(directory);
  return join(directory, 'active-mutation.json');
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('crash recovery lease', () => {
  it('durably records original states without storing credentials and rejects a second owner', () => {
    const path = temporaryPath();
    const lease: MutationLease = {
      version: 1, id: 'run-1', createdAt: '2026-11-26T00:00:00.000Z', apiOrigin: 'http://localhost:8000',
      environmentId: 12, projectId: 4, organisationId: 2,
      states: [{ id: 89, featureId: 45, name: 'checkout_v2', enabled: false, value: null }],
    };
    createMutationLease(lease, path);
    expect(readMutationLease(path)).toEqual(lease);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, 'utf8')).not.toContain('managementKey');
    expect(() => createMutationLease(lease, path)).toThrow();
    clearMutationLease(path);
    expect(readMutationLease(path)).toBeNull();
  });

  it('fails closed when a prior restore record is malformed', () => {
    const path = temporaryPath();
    createMutationLease({
      version: 1, id: 'run-2', createdAt: '2026-11-26T00:00:00.000Z', apiOrigin: 'http://localhost:8000',
      environmentId: 12, projectId: 4, organisationId: 2,
      states: [{ id: 89, featureId: 45, name: 'checkout_v2', enabled: false, value: null }],
    }, path);
    clearMutationLease(path);
    writeFileSync(path, '{broken');
    expect(() => readMutationLease(path)).toThrow();
  });
});
