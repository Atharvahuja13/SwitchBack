import type { FlagMap } from './contracts.js';

declare global {
  interface Window {
    __SWITCHBACK_EVALUATION__?: {
      ready: boolean;
      environmentKey: string;
      identity: string;
      flags: FlagMap;
    };
  }
}

export {};
