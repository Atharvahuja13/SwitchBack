import type { IFlagsmith } from '@flagsmith/flagsmith';
import type { FlagMap } from '../../../src/shared/contracts.js';

export type SwitchbackFlagsmithOptions = {
  apiUrl: string;
  environmentKey: string;
  identity: string;
  traits?: Record<string, string | number | boolean>;
};

export function toSwitchbackFlagMap(flags: ReturnType<IFlagsmith['getAllFlags']>): FlagMap {
  return Object.fromEntries(Object.entries(flags).map(([name, flag]) => [name, { enabled: flag.enabled, value: flag.value }]));
}

/**
 * Initialize the official Flagsmith JavaScript SDK with a synthetic identity,
 * then expose only evaluated flag names/states for browser replay verification.
 * Traits and credentials are never written to the bridge.
 */
export async function initializeSwitchbackFlagsmith(client: IFlagsmith, options: SwitchbackFlagsmithOptions): Promise<void> {
  const api = options.apiUrl.replace(/\/+$/, '') + '/api/v1/';
  const identity = options.identity;
  const publish = () => {
    window.__SWITCHBACK_EVALUATION__ = {
      ready: true,
      environmentKey: options.environmentKey,
      identity,
      flags: toSwitchbackFlagMap(client.getAllFlags()),
    };
  };
  window.__SWITCHBACK_EVALUATION__ = { ready: false, environmentKey: options.environmentKey, identity, flags: {} };
  await client.init({
    api,
    environmentID: options.environmentKey,
    evaluationContext: { identity: { identifier: identity, transient: true, traits: options.traits } },
    enableAnalytics: false,
    realtime: false,
    cacheFlags: false,
    enableLogs: false,
    onChange: publish,
  });
  publish();
}
