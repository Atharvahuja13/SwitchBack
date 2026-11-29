#!/usr/bin/env node
import { ensureNativePlayground } from '../src/server/native-playground-runtime.ts';

try {
  const result = await ensureNativePlayground({ onProgress: (message) => process.stdout.write(`${message}\n`) });
  process.stdout.write(`Flagsmith ${result.status} at ${result.url}${result.pid ? ` (PID ${result.pid})` : ''}.\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'The native Flagsmith runtime could not be started.'}\n`);
  process.exitCode = 1;
}
