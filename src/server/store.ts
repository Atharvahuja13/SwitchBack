import { mkdirSync, readFileSync, readdirSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { Experiment, Journey } from '../shared/contracts.js';

const dataDir = resolve(process.env.SWITCHBACK_DATA_DIR ?? '.switchback');
const databasePath = join(dataDir, 'switchback.sqlite');
mkdirSync(join(dataDir, 'artifacts'), { recursive: true });
const db = new DatabaseSync(databasePath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS journeys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    app_url TEXT NOT NULL,
    version INTEGER NOT NULL,
    document TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS experiments (
    id TEXT PRIMARY KEY,
    investigation_id TEXT NOT NULL,
    journey_id TEXT NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    classification TEXT NOT NULL,
    document TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS experiments_investigation_idx ON experiments(investigation_id, created_at);
  CREATE INDEX IF NOT EXISTS experiments_journey_idx ON experiments(journey_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS investigation_jobs (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    document TEXT NOT NULL,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS investigation_jobs_started_idx ON investigation_jobs(started_at DESC);
`);

export type PersistedJobHeader = { id: string; status: string; startedAt: string };

export function saveJobSnapshot<T extends PersistedJobHeader>(job: T): void {
  db.prepare(`INSERT INTO investigation_jobs(id, status, document, started_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status = excluded.status, document = excluded.document, updated_at = excluded.updated_at`)
    .run(job.id, job.status, JSON.stringify(job), job.startedAt, new Date().toISOString());
}

export function listJobSnapshots<T>(): T[] {
  const rows = db.prepare('SELECT document FROM investigation_jobs ORDER BY started_at DESC LIMIT 25').all() as Array<{ document: string }>;
  return rows.map((row) => JSON.parse(row.document) as T);
}

export function createJourney(input: Omit<Journey, 'id' | 'version' | 'createdAt' | 'updatedAt'>): Journey {
  const now = new Date().toISOString();
  const journey: Journey = { ...input, id: randomUUID(), version: 1, createdAt: now, updatedAt: now };
  db.prepare('INSERT INTO journeys(id, name, app_url, version, document, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(journey.id, journey.name, journey.appUrl, journey.version, JSON.stringify(journey), now, now);
  return journey;
}

export function updateJourney(id: string, input: Omit<Journey, 'id' | 'version' | 'createdAt' | 'updatedAt'>): Journey | null {
  const current = getJourney(id);
  if (!current) return null;
  const journey: Journey = { ...input, id, version: current.version + 1, createdAt: current.createdAt, updatedAt: new Date().toISOString() };
  db.prepare('UPDATE journeys SET name = ?, app_url = ?, version = ?, document = ?, updated_at = ? WHERE id = ?')
    .run(journey.name, journey.appUrl, journey.version, JSON.stringify(journey), journey.updatedAt, id);
  return journey;
}

export function listJourneys(): Journey[] {
  return (db.prepare('SELECT document FROM journeys ORDER BY updated_at DESC').all() as Array<{ document: string }>).map((row) => JSON.parse(row.document) as Journey);
}

export function getJourney(id: string): Journey | null {
  const row = db.prepare('SELECT document FROM journeys WHERE id = ?').get(id) as { document: string } | undefined;
  return row ? JSON.parse(row.document) as Journey : null;
}

export function deleteJourney(id: string): boolean {
  const result = db.prepare('DELETE FROM journeys WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

export function saveExperiment(experiment: Experiment): void {
  db.prepare('INSERT INTO experiments(id, investigation_id, journey_id, status, classification, document, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(experiment.id, experiment.investigationId, experiment.journeyId, experiment.status, experiment.classification, JSON.stringify(experiment), experiment.startedAt);
}

export function listExperiments(options: { investigationId?: string; journeyId?: string; limit?: number } = {}): Experiment[] {
  const limit = Math.max(1, Math.min(200, options.limit ?? 100));
  const clauses: string[] = [];
  const args: Array<string | number> = [];
  if (options.investigationId) { clauses.push('investigation_id = ?'); args.push(options.investigationId); }
  if (options.journeyId) { clauses.push('journey_id = ?'); args.push(options.journeyId); }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT document FROM experiments ${where} ORDER BY created_at DESC LIMIT ?`).all(...args, limit) as Array<{ document: string }>;
  return rows.map((row) => JSON.parse(row.document) as Experiment);
}

export function getExperiment(id: string): Experiment | null {
  const row = db.prepare('SELECT document FROM experiments WHERE id = ?').get(id) as { document: string } | undefined;
  return row ? JSON.parse(row.document) as Experiment : null;
}

export function saveScreenshot(experimentId: string, bytes: Buffer): string | null {
  const maxScreenshotBytes = 2 * 1024 * 1024;
  if (bytes.byteLength > maxScreenshotBytes) return null;
  const filename = `${experimentId}.png`;
  const artifacts = join(dataDir, 'artifacts');
  writeFileSync(join(artifacts, filename), bytes, { mode: 0o600 });
  const candidates = readdirSync(artifacts)
    .filter((name) => /^[0-9a-f-]+\.png$/i.test(name))
    .map((name) => ({ path: join(artifacts, name), modified: statSync(join(artifacts, name)).mtimeMs, size: statSync(join(artifacts, name)).size }))
    .sort((left, right) => left.modified - right.modified);
  let totalBytes = candidates.reduce((total, item) => total + item.size, 0);
  while (candidates.length > 40 || totalBytes > 80 * 1024 * 1024) {
    const oldest = candidates.shift();
    if (!oldest) break;
    try { unlinkSync(oldest.path); } catch { /* another cleanup already removed it */ }
    totalBytes -= oldest.size;
  }
  return filename;
}

export function readScreenshot(filename: string): Buffer | null {
  if (!/^[0-9a-f-]+\.png$/i.test(filename)) return null;
  try { return readFileSync(join(dataDir, 'artifacts', filename)); } catch { return null; }
}

export function deleteAllData(): void {
  db.exec('DELETE FROM experiments; DELETE FROM investigation_jobs; DELETE FROM journeys;');
  // Screenshots are removed from the same local data directory on explicit deletion.
  const artifacts = join(dataDir, 'artifacts');
  for (const file of readdirSync(artifacts)) {
    try { unlinkSync(join(artifacts, file)); } catch { /* already removed */ }
  }
}

export function getStoreSummary() {
  const journeyCount = Number((db.prepare('SELECT COUNT(*) AS count FROM journeys').get() as { count: number }).count);
  const experimentCount = Number((db.prepare('SELECT COUNT(*) AS count FROM experiments').get() as { count: number }).count);
  const latest = db.prepare('SELECT document FROM experiments ORDER BY created_at DESC LIMIT 1').get() as { document: string } | undefined;
  return { journeyCount, experimentCount, latestExperiment: latest ? JSON.parse(latest.document) as Experiment : null, storagePath: dataDir };
}

export function getResourceUsage() {
  let storedBytes = 0;
  const pending = [dataDir];
  while (pending.length) {
    const current = pending.pop()!;
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else {
        try { storedBytes += statSync(path).size; } catch { /* file may have been removed during measurement */ }
      }
    }
  }
  const filesystem = statfsSync(dataDir);
  const memory = process.memoryUsage();
  const screenshots = readdirSync(join(dataDir, 'artifacts'))
    .filter((name) => /^[0-9a-f-]+\.png$/i.test(name))
    .map((name) => statSync(join(dataDir, 'artifacts', name)).size);
  return {
    processRssBytes: memory.rss,
    heapUsedBytes: memory.heapUsed,
    dataDirectoryBytes: storedBytes,
    availableDiskBytes: filesystem.bavail * filesystem.bsize,
    screenshotCount: screenshots.length,
    screenshotBytes: screenshots.reduce((total, size) => total + size, 0),
  };
}
