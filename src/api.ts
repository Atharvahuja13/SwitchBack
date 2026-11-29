import type { ConnectionSummary, Experiment, Journey, PlaygroundReadiness, ToolingAudit, WorkspaceStatus } from './shared/contracts.js';

export type Job = {
  id: string;
  type: 'replay' | 'investigation';
  status: 'queued' | 'running' | 'complete' | 'partial' | 'failed' | 'cancelled';
  startedAt: string;
  finishedAt: string | null;
  experimentIds: string[];
  events: Array<{ seq: number; at: string; kind: string; message: string; experimentId?: string; subset?: string[]; outcome?: string }>;
  summary: string | null;
  reduction: { minimal: string[]; minimality: string; trace: Array<{ subset: string[]; outcome: string; experimentId: string; reason?: string; failureSignature?: string }>; budgetExhausted: boolean } | null;
  workaround: { status: 'verified' | 'failed' | 'inconclusive'; changedFlags: string[]; experimentIds: string[]; summary: string } | null;
};

export type RecordingStatus = {
  active: boolean;
  browserOpen: boolean;
  name: string;
  appUrl: string;
  recordedStepCount: number;
  skippedInteractionCount: number;
  recordSyntheticInputs: boolean;
  allowMutatingRequests: boolean;
};

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`);
  return data as T;
}

export const api = {
  auditTooling: () => request<{ audit: ToolingAudit }>('/api/tooling/audit', { method: 'POST', body: '{}' }),
  status: () => request<WorkspaceStatus>('/api/status'),
  playgroundStatus: () => request<PlaygroundReadiness>('/api/playground/status'),
  connection: () => request<{ connection: ConnectionSummary | null }>('/api/connection'),
  launchPlayground: () => request<{ connection: ConnectionSummary; sampleAppUrls: string[] }>('/api/playground/launch', { method: 'POST', body: '{}' }),
  recording: () => request<{ recording: RecordingStatus | null }>('/api/recordings/current'),
  startRecording: (input: { name: string; appUrl: string; allowMutatingRequests: boolean; recordSyntheticInputs: boolean; writeAcknowledgement?: string }) => request<{ recording: RecordingStatus }>('/api/recordings/start', { method: 'POST', body: JSON.stringify(input) }),
  stopRecording: (successText: string) => request<{ journey: Journey }>('/api/recordings/stop', { method: 'POST', body: JSON.stringify({ successText }) }),
  cancelRecording: () => request<{ cancelled: boolean }>('/api/recordings/cancel', { method: 'POST', body: '{}' }),
  connect: (input: { apiUrl: string; environmentKey: string; serverEnvironmentKey: string; managementKey: string; sandboxAcknowledgement: 'I authorize temporary changes to this isolated environment' }) => request<{ connection: ConnectionSummary }>('/api/connection/check', { method: 'POST', body: JSON.stringify(input) }),
  disconnect: () => request<{ disconnected: boolean }>('/api/connection/disconnect', { method: 'POST', body: '{}' }),
  journeys: () => request<{ journeys: Journey[] }>('/api/journeys'),
  createJourney: (input: Omit<Journey, 'id' | 'version' | 'createdAt' | 'updatedAt'>) => request<{ journey: Journey }>('/api/journeys', { method: 'POST', body: JSON.stringify(input) }),
  experiments: () => request<{ experiments: Experiment[] }>('/api/experiments'),
  createReplay: (input: { journeyId: string; candidate: Record<string, boolean>; identity: string }) => request<{ job: Job }>('/api/experiments/replay', { method: 'POST', body: JSON.stringify(input) }),
  createInvestigation: (input: { journeyId: string; identity: string; changedFlags: string[]; maxExperiments: number }) => request<{ job: Job }>('/api/investigations', { method: 'POST', body: JSON.stringify(input) }),
  job: (id: string) => request<{ job: Job }>(`/api/jobs/${id}`),
  jobs: () => request<{ jobs: Job[] }>('/api/jobs'),
  cancel: (id: string) => request<{ cancelled: boolean }>(`/api/jobs/${id}/cancel`, { method: 'POST', body: '{}' }),
  deleteData: () => request<{ deleted: boolean; message: string }>('/api/data', { method: 'DELETE' }),
};
