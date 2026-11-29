export type JourneyStep =
  | { id: string; type: 'navigate'; path: string }
  | { id: string; type: 'click'; selector: string; label: string }
  | { id: string; type: 'fill'; selector: string; label: string; value: string; synthetic: true }
  | { id: string; type: 'select'; selector: string; label: string; value: string; synthetic: true }
  | { id: string; type: 'assert-text'; selector: string; expected: string; label: string };

export type Journey = {
  id: string;
  name: string;
  appUrl: string;
  version: number;
  allowMutatingRequests: boolean;
  steps: JourneyStep[];
  createdAt: string;
  updatedAt: string;
};

export type FlagValue = { enabled: boolean; value: string | number | boolean | null };
export type FlagMap = Record<string, FlagValue>;
export type CandidateMap = Record<string, boolean>;

export type ToolingAudit = {
  verifiedAt: string;
  environmentName: string;
  flagCount: number;
  cliVersion: string;
  cliMatches: boolean;
  mcpServer: string;
  mcpToolCount: number;
  mcpReadTool: string;
  mcpMatches: boolean;
};

export type ExperimentStatus = 'scheduled' | 'running' | 'passed' | 'failed' | 'inconclusive' | 'cancelled';
export type FailureClass =
  | 'reproducible-failure'
  | 'reproducible-success'
  | 'intermittent'
  | 'infrastructure-failure'
  | 'inconclusive';

export type AssertionResult = {
  id: string;
  label: string;
  passed: boolean;
  expected: string;
  actual: string;
};

export type BrowserEvidence = {
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: Array<{ method: string; url: string; failure: string }>;
  blockedRequests: number;
};

export type Experiment = {
  id: string;
  investigationId: string;
  parentId: string | null;
  journeyId: string;
  status: ExperimentStatus;
  classification: FailureClass;
  baseline: FlagMap;
  candidate: FlagMap;
  changedFlags: string[];
  identity: string;
  assertions: AssertionResult[];
  evidence: BrowserEvidence;
  screenshotPath: string | null;
  startedAt: string;
  durationMs: number;
  error: string | null;
  failureSignature: string | null;
  reproductionRunIds: string[];
  trace: string;
};

export type ConnectionSummary = {
  connected: boolean;
  apiUrl: string;
  environmentName: string;
  environmentId: number;
  environmentKeySuffix: string;
  isSandbox: boolean;
  features: Array<{ name: string; enabled: boolean; value: string | number | boolean | null; stateId: number }>;
  checkedAt: string;
};

export type WorkspaceStatus = {
  apiReady: boolean;
  connected: boolean;
  environment: ConnectionSummary | null;
  journeyCount: number;
  experimentCount: number;
  latestExperiment: Experiment | null;
  storagePath: string;
  resourceUsage: {
    processRssBytes: number;
    heapUsedBytes: number;
    dataDirectoryBytes: number;
    availableDiskBytes: number;
    screenshotCount: number;
    screenshotBytes: number;
  };
  pendingRestore: { apiOrigin: string; environmentId: number; flagNames: string[] } | null;
};

export type PlaygroundReadiness = {
  state: 'ready' | 'setup-required';
  flagsmithReachable: boolean;
  flagsmithVersion: string | null;
  bundledCredentialsConfigured: boolean;
  sandboxVerified: boolean;
  sampleAppsReachable: [boolean, boolean];
  dockerComposeAvailable: boolean;
  dockerComposeCheck: 'available' | 'missing' | 'timed-out' | 'check-failed';
  dockerComposeVersion: string | null;
  dockerDaemonRunning: boolean;
  dockerDaemonCheck: 'responding' | 'no-local-socket' | 'not-responding';
  totalMemoryBytes: number;
  availableDiskBytes: number;
  blockers: string[];
  checkedAt: string;
};
