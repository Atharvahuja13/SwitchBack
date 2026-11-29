import { Flagsmith } from '@flagsmith/nodejs';
import dns from 'node:dns/promises';
import net from 'node:net';
import type { CandidateMap, FlagMap } from '../../shared/contracts.js';
import type { ConnectionInput } from '../validation.js';
import { clearMutationLease, readMutationLease, type MutationLease } from './mutation-lease.js';

export type VerifiedEnvironment = {
  id: number;
  name: string;
  apiKey: string;
  project: number;
  organisation: number;
};

export type ManagedFeatureState = {
  id: number;
  featureId: number;
  name: string;
  enabled: boolean;
  value: string | number | boolean | null;
  segment: number | null;
  identity: number | null;
  raw: Record<string, unknown>;
};

export type FlagsmithConnection = {
  apiUrl: string;
  environmentKey: string;
  serverEnvironmentKey: string;
  environment: VerifiedEnvironment;
  managementKey: string;
  sandboxVerified: true;
  connectedAt: string;
};

const timeout = 7000;
const productionName = /(^|[^a-z])(prod|production|live)([^a-z]|$)/i;
const sandboxName = /sandbox|switchback|test|development|(^|[^a-z])dev([^a-z]|$)|local/i;

export function isProductionEnvironmentName(name: string): boolean { return productionName.test(name); }
export function isSandboxEnvironmentName(name: string): boolean { return sandboxName.test(name) && !productionName.test(name); }

export function normalizeApiUrl(input: string): string {
  const parsed = new URL(input);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Flagsmith URL must use HTTP or HTTPS.');
  if (parsed.username || parsed.password) throw new Error('Do not put credentials in the Flagsmith URL.');
  if (parsed.search || parsed.hash) throw new Error('Flagsmith API addresses cannot include a query string or fragment.');
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '').replace(/\/api\/v1$/i, '')}/api/v1`;
  return parsed.toString().replace(/\/$/, '');
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
}

function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 0 || a >= 224;
  }
  if (net.isIPv6(address)) {
    const v = address.toLowerCase();
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80:') || v.startsWith('::ffff:127.');
  }
  return true;
}

export async function assertSafeOrigin(raw: string): Promise<string> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Enter a complete application URL, including http:// or https://.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS application URLs are supported.');
  if (url.username || url.password) throw new Error('Application URLs cannot contain credentials.');
  if ([...url.searchParams.keys()].some((key) => /token|secret|password|authorization|api[-_]?key|session/i.test(key))) throw new Error('Application URLs cannot include credentials or secret-bearing query parameters.');
  if (url.port && !/^\d{1,5}$/.test(url.port)) throw new Error('Invalid URL port.');
  const host = url.hostname.toLowerCase();
  if (isLoopback(host)) return url.origin;
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (addresses.length === 0) throw new Error('The application host could not be resolved.');
  if (addresses.some(({ address }) => isPrivateAddress(address))) throw new Error('This host resolves to a private network address. Use localhost for a local test app or a publicly routable test host.');
  if (url.protocol !== 'https:') throw new Error('Remote application hosts must use HTTPS.');
  return url.origin;
}

function cleanObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Flagsmith returned an unexpected object.');
  return value as Record<string, unknown>;
}

function valueFromState(state: Record<string, unknown>): string | number | boolean | null {
  const value = state.feature_state_value;
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return value as string | number | boolean | null;
  if (value && typeof value === 'object') {
    const typed = value as Record<string, unknown>;
    for (const key of ['boolean_value', 'integer_value', 'string_value']) {
      if (typed[key] !== null && typed[key] !== undefined) return typed[key] as string | number | boolean;
    }
  }
  return null;
}

function itemsFromPage(json: unknown): Record<string, unknown>[] {
  if (Array.isArray(json)) return json.map(cleanObject);
  const obj = cleanObject(json);
  if (Array.isArray(obj.results)) return obj.results.map(cleanObject);
  if (Array.isArray(obj.features)) return obj.features.map(cleanObject);
  throw new Error('Flagsmith returned an unsupported paginated response.');
}

async function fetchJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
  if (response.status >= 300 && response.status < 400) throw new Error('Flagsmith redirected the request. Redirects are blocked for credential safety.');
  const body = await response.text();
  if (!response.ok) throw new Error(`Flagsmith returned HTTP ${response.status}. Check the host, key permissions, and environment.`);
  try { return JSON.parse(body); } catch { throw new Error('Flagsmith returned invalid JSON.'); }
}

async function managementGet(base: string, key: string, path: string): Promise<unknown> {
  return fetchJson(`${base}${path}`, { headers: { Authorization: `Api-Key ${key}`, Accept: 'application/json' } });
}

async function discoverEnvironment(base: string, key: string, environmentKey: string): Promise<VerifiedEnvironment> {
  // Flagsmith's self-hosted environment list requires a project query value.
  // Resolve the supplied environment key directly, then read its parent project
  // to capture the organisation ID used by the durable restore guard.
  const rawEnvironment = cleanObject(await managementGet(base, key, `/environments/${encodeURIComponent(environmentKey)}/`));
  const projectId = Number(rawEnvironment.project);
  if (String(rawEnvironment.api_key ?? '') !== environmentKey || !Number.isFinite(Number(rawEnvironment.id)) || !Number.isFinite(projectId)) {
    throw new Error('The Management API did not resolve the supplied environment key to a complete environment. Check the key and Management API permissions.');
  }
  const rawProject = cleanObject(await managementGet(base, key, `/projects/${projectId}/`));
  const organisationId = Number(rawProject.organisation);
  if (!Number.isFinite(organisationId)) throw new Error('Flagsmith did not return the environment’s parent organisation; sandbox identity cannot be verified.');
  const environment: VerifiedEnvironment = {
    id: Number(rawEnvironment.id),
    name: String(rawEnvironment.name ?? ''),
    apiKey: String(rawEnvironment.api_key),
    project: projectId,
    organisation: organisationId,
  };
  if (isProductionEnvironmentName(environment.name)) throw new Error(`The selected Flagsmith environment “${environment.name}” looks production-like. Connect a dedicated test or sandbox environment.`);
  if (!isSandboxEnvironmentName(environment.name)) throw new Error(`The selected environment “${environment.name}” is not clearly labelled as a sandbox, test, development, or local environment.`);
  return environment;
}

function leaseStateSnapshots(lease: MutationLease): ManagedFeatureState[] {
  return lease.states.map((state) => ({ ...state, segment: null, identity: null, raw: {} }));
}

async function restoreLease(connection: FlagsmithConnection, lease: MutationLease, currentStates: ManagedFeatureState[]): Promise<void> {
  const target = leaseStateSnapshots(lease);
  const currentById = new Map(currentStates.map((state) => [state.id, state]));
  for (const original of target) {
    const current = currentById.get(original.id);
    if (!current || current.name !== original.name || current.featureId !== original.featureId) {
      throw new Error(`Restore record no longer matches Flagsmith feature “${original.name}”; no further writes are allowed.`);
    }
  }
  await restoreFeatureStates(connection, target);
  clearMutationLease();
}

export async function restoreFeatureStates(connection: FlagsmithConnection, states: ManagedFeatureState[]): Promise<void> {
  if (connection.sandboxVerified !== true || isProductionEnvironmentName(connection.environment.name) || !isSandboxEnvironmentName(connection.environment.name)) {
    throw new Error('Sandbox validation failed; no Flagsmith state was changed.');
  }
  for (const state of states) {
    const response = await fetchJson(`${connection.apiUrl}/features/featurestates/${state.id}/`, {
      method: 'PATCH',
      headers: { Authorization: `Api-Key ${connection.managementKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ feature: state.featureId, environment: connection.environment.id, enabled: state.enabled, feature_state_value: stateValueWire(state.value) }),
    });
    const updated = cleanObject(response);
    if (typeof updated.enabled !== 'boolean' || updated.enabled !== state.enabled) throw new Error(`Flagsmith did not confirm the restored state for “${state.name}”.`);
  }
  const verified = await listFeatureStates(connection);
  const byId = new Map(verified.map((state) => [state.id, state]));
  for (const expected of states) {
    const actual = byId.get(expected.id);
    if (!actual || actual.name !== expected.name || actual.enabled !== expected.enabled || actual.value !== expected.value) {
      throw new Error(`Flagsmith did not return the captured state for “${expected.name}” after restoration.`);
    }
  }
}

export async function verifyConnection(input: ConnectionInput): Promise<{ connection: FlagsmithConnection; states: ManagedFeatureState[] }> {
  const base = normalizeApiUrl(input.apiUrl);
  const origin = new URL(base).origin;
  await assertSafeOrigin(origin);
  const env = await discoverEnvironment(base, input.managementKey, input.environmentKey);
  const connection: FlagsmithConnection = {
    apiUrl: base,
    environmentKey: env.apiKey,
    serverEnvironmentKey: input.serverEnvironmentKey,
    environment: env,
    managementKey: input.managementKey,
    sandboxVerified: true,
    connectedAt: new Date().toISOString(),
  };
  const states = await listFeatureStates(connection);
  const pending = readMutationLease();
  if (pending) {
    const sameTarget = pending.apiOrigin === origin && pending.environmentId === env.id && pending.projectId === env.project && pending.organisationId === env.organisation;
    if (!sameTarget) throw new Error(`A previous run left a restore record for environment ${pending.environmentId} at ${pending.apiOrigin}. Reconnect to that exact Flagsmith environment to restore it before using another target.`);
    await restoreLease(connection, pending, states);
  }
  if (states.length === 0) throw new Error('This environment has no default feature states to inspect. Create at least one flag in its project.');
  return { connection, states };
}

export async function listFeatureStates(connection: FlagsmithConnection): Promise<ManagedFeatureState[]> {
  if (connection.sandboxVerified !== true) throw new Error('This environment has not passed the sandbox gate.');
  const states: ManagedFeatureState[] = [];
  for (let page = 1; page <= 50; page += 1) {
    const payload = await managementGet(connection.apiUrl, connection.managementKey, `/projects/${connection.environment.project}/features/?environment=${connection.environment.id}&page=${page}`);
    const entries = itemsFromPage(payload);
    for (const raw of entries) {
      if (raw.environment_feature_state == null) continue;
      const featureState = cleanObject(raw.environment_feature_state);
      states.push({
        id: Number(featureState.id),
        featureId: Number(raw.id),
        name: String(raw.name ?? ''),
        enabled: Boolean(featureState.enabled),
        value: valueFromState(featureState),
        segment: null,
        identity: null,
        raw: featureState,
      });
    }
    const obj = Array.isArray(payload) ? null : cleanObject(payload);
    if (!obj || !obj.next || entries.length === 0) break;
    if (page === 50) throw new Error('Feature-state listing exceeded 50 pages; narrow the project before investigating.');
  }
  return states.filter((state) => Number.isFinite(state.id) && state.name);
}

function stateValueWire(value: string | number | boolean | null): Record<string, unknown> {
  if (typeof value === 'boolean') return { type: 'bool', boolean_value: value, integer_value: null, string_value: null };
  if (typeof value === 'number') return { type: 'int', boolean_value: null, integer_value: value, string_value: null };
  if (typeof value === 'string') return { type: 'unicode', boolean_value: null, integer_value: null, string_value: value };
  return { type: null, boolean_value: null, integer_value: null, string_value: null };
}

export async function writeCandidate(connection: FlagsmithConnection, states: ManagedFeatureState[], candidate: CandidateMap): Promise<void> {
  if (connection.sandboxVerified !== true || isProductionEnvironmentName(connection.environment.name) || !isSandboxEnvironmentName(connection.environment.name)) {
    throw new Error('Sandbox validation failed; no Flagsmith state was changed.');
  }
  const resolved = await discoverEnvironment(connection.apiUrl, connection.managementKey, connection.environmentKey);
  if (resolved.id !== connection.environment.id || resolved.project !== connection.environment.project || resolved.organisation !== connection.environment.organisation) {
    throw new Error('The Flagsmith environment identity changed after approval; no configuration was changed.');
  }
  const byName = new Map(states.map((state) => [state.name, state]));
  for (const [name, enabled] of Object.entries(candidate)) {
    const state = byName.get(name);
    if (!state || state.segment !== null || state.identity !== null) throw new Error(`“${name}” is not a default feature state in the selected sandbox.`);
    const response = await fetchJson(`${connection.apiUrl}/features/featurestates/${state.id}/`, {
      method: 'PATCH',
      headers: { Authorization: `Api-Key ${connection.managementKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ feature: state.featureId, environment: connection.environment.id, enabled, feature_state_value: stateValueWire(state.value) }),
    });
    const updated = cleanObject(response);
    if (typeof updated.enabled !== 'boolean' || updated.enabled !== enabled) throw new Error(`Flagsmith did not confirm the requested state for “${name}”.`);
  }
}

export async function evaluateFlags(connection: FlagsmithConnection, identity: string, traits: Record<string, string | number | boolean> = {}): Promise<FlagMap> {
  const client = new Flagsmith({
    apiUrl: `${connection.apiUrl}/`,
    environmentKey: connection.serverEnvironmentKey,
    enableAnalytics: false,
    retries: 0,
    requestTimeoutSeconds: timeout / 1000,
  });
  try {
    const flags = await client.getIdentityFlags(identity, traits, true);
    return Object.fromEntries(flags.allFlags().map((flag) => [flag.featureName, { enabled: flag.enabled, value: flag.value ?? null }]));
  } catch {
    throw new Error('The official Flagsmith server-side SDK could not evaluate this synthetic identity. Check the server-side environment key and API address.');
  } finally {
    await client.close(0).catch(() => undefined);
  }
}

export function assertCandidateEvaluated(candidate: CandidateMap, evaluation: FlagMap): void {
  for (const [name, desired] of Object.entries(candidate)) {
    const actual = evaluation[name];
    if (!actual) throw new CandidateEvaluationError(`Flagsmith evaluation did not return “${name}”; this run is inconclusive.`);
    if (actual.enabled !== desired) throw new CandidateEvaluationError(`Flagsmith evaluated “${name}” as ${actual.enabled ? 'enabled' : 'disabled'}, expected ${desired ? 'enabled' : 'disabled'}. A segment or identity override may take precedence.`);
  }
}

export class CandidateEvaluationError extends Error {
  constructor(message: string) { super(message); this.name = 'CandidateEvaluationError'; }
}

export function toFlagMap(states: ManagedFeatureState[]): FlagMap {
  return Object.fromEntries(states.map(({ name, enabled, value }) => [name, { enabled, value }]));
}

export function toConnectionSummary(connection: FlagsmithConnection, states: ManagedFeatureState[]) {
  return {
    connected: true as const,
    apiUrl: connection.apiUrl,
    environmentName: connection.environment.name,
    environmentId: connection.environment.id,
    environmentKeySuffix: connection.environmentKey.slice(-6),
    isSandbox: connection.sandboxVerified,
    features: states.map(({ id, name, enabled, value }) => ({ stateId: id, name, enabled, value })),
    checkedAt: connection.connectedAt,
  };
}

export function sanitizeError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Unknown integration error.';
  return message.replace(/(Api-Key\s+)[^\s]+/gi, '$1[redacted]').replace(/([?&](?:token|key|secret|password)=)[^&\s]*/gi, '$1[redacted]');
}
