import { closeSync, existsSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { ManagedFeatureState } from './client.js';

export type MutationLease = {
  version: 1;
  id: string;
  createdAt: string;
  apiOrigin: string;
  environmentId: number;
  projectId: number;
  organisationId: number;
  states: Array<Pick<ManagedFeatureState, 'id' | 'featureId' | 'name' | 'enabled' | 'value'>>;
};

export function mutationLeasePath(): string {
  return resolve(process.env.SWITCHBACK_DATA_DIR ?? '.switchback', 'active-mutation.json');
}

export function readMutationLease(path = mutationLeasePath()): MutationLease | null {
  if (!existsSync(path)) return null;
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object') throw new Error('An unreadable Flagsmith restore record exists; writes are blocked until it is repaired.');
  const lease = value as Partial<MutationLease>;
  if (lease.version !== 1 || typeof lease.id !== 'string' || !Array.isArray(lease.states) || typeof lease.apiOrigin !== 'string' || !Number.isFinite(lease.environmentId)) {
    throw new Error('An invalid Flagsmith restore record exists; writes are blocked until it is repaired.');
  }
  return lease as MutationLease;
}

export function createMutationLease(lease: MutationLease, path = mutationLeasePath()): void {
  const handle = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(handle, JSON.stringify(lease));
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  const directory = openSync(dirname(path), 'r');
  try { fsyncSync(directory); } finally { closeSync(directory); }
}

export function clearMutationLease(path = mutationLeasePath()): void {
  if (!existsSync(path)) return;
  unlinkSync(path);
  const directory = openSync(dirname(path), 'r');
  try { fsyncSync(directory); } finally { closeSync(directory); }
}
