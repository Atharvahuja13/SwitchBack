import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const localPlaygroundSchema = z.object({
  apiUrl: z.literal('http://127.0.0.1:8000'),
  environmentKey: z.string().trim().min(8).max(512),
  serverEnvironmentKey: z.string().trim().min(8).max(512),
  managementKey: z.string().trim().min(8).max(2048),
}).strict();

export type LocalPlaygroundCredentials = z.infer<typeof localPlaygroundSchema>;

export function localPlaygroundCredentialsPath(): string {
  return resolve(process.env.SWITCHBACK_CONFIG_DIR ?? process.env.SWITCHBACK_DATA_DIR ?? '.switchback', 'playground-credentials.json');
}

export function readLocalPlaygroundCredentials(): { credentials: LocalPlaygroundCredentials | null; blocker: string | null } {
  const path = localPlaygroundCredentialsPath();
  let details;
  try { details = lstatSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { credentials: null, blocker: 'The bundled Flagsmith sandbox credentials have not been provisioned.' };
    return { credentials: null, blocker: 'The bundled Flagsmith credential file could not be checked safely.' };
  }
  if (!details.isFile() || details.isSymbolicLink()) return { credentials: null, blocker: 'The bundled Flagsmith credential file must be a regular file, not a link.' };
  if ((details.mode & 0o077) !== 0) return { credentials: null, blocker: 'The bundled Flagsmith credential file permissions are too broad; restrict it to its owner.' };
  if (details.size > 4096) return { credentials: null, blocker: 'The bundled Flagsmith credential file is larger than expected.' };

  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const result = localPlaygroundSchema.safeParse(parsed);
    if (!result.success) return { credentials: null, blocker: 'The bundled Flagsmith credentials are incomplete or do not point to the local service.' };
    return { credentials: result.data, blocker: null };
  } catch {
    return { credentials: null, blocker: 'The bundled Flagsmith credential file is unreadable or invalid.' };
  }
}
