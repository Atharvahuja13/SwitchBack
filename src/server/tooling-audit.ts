import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolingAudit } from '../shared/contracts.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
let running: Promise<ToolingAudit> | null = null;

export function auditFlagsmithTools(): Promise<ToolingAudit> {
  if (running) return running;
  const operation = (async () => {
    const output = resolve(process.env.SWITCHBACK_DATA_DIR ?? resolve(root, '.switchback/workspace'), 'tooling-audit');
    await mkdir(output, { recursive: true, mode: 0o700 });
    await new Promise<void>((done, reject) => {
      const child = spawn(process.execPath, [resolve(root, 'scripts/verify-flagsmith-tooling.mjs')], { cwd: root, stdio: 'ignore', env: { ...process.env, SWITCHBACK_TOOLING_OUTPUT_DIR: output } });
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('The Flagsmith tooling check timed out. Your sandbox configuration was not changed.')); }, 120000);
      child.once('error', () => { clearTimeout(timer); reject(new Error('The Flagsmith tooling checker could not start.')); });
      child.once('exit', async (code) => {
        clearTimeout(timer);
        if (code === 0) return done();
        try {
          const detail = JSON.parse(await readFile(resolve(output, 'flagsmith-tooling-blocker.json'), 'utf8'));
          reject(new Error(`Flagsmith tooling check: ${String(detail.reason ?? 'the official tools did not return matching sandbox states').slice(0, 400)}`));
        } catch { reject(new Error('The official Flagsmith tools could not verify matching sandbox states. Check the local tooling setup.')); }
      });
    });
    const proof = JSON.parse(await readFile(resolve(output, 'flagsmith-tooling-proof.json'), 'utf8'));
    if (proof.verification !== 'passed' || proof.writesPerformed !== false || proof.credentialsRecorded !== false || proof.cli?.listMatchesManagementApi !== true || proof.cli?.evaluationMatchesManagementApi !== true || proof.mcp?.matchesManagementApi !== true) throw new Error('The Flagsmith tools did not produce a verified read-only audit.');
    return {
      verifiedAt: String(proof.generatedAt), environmentName: String(proof.target.environmentName),
      flagCount: Object.keys(proof.directManagementRead).length,
      cliVersion: String(proof.cli.version), cliMatches: true,
      mcpServer: String(proof.mcp.serverName), mcpToolCount: Number(proof.mcp.discoveredToolCount),
      mcpReadTool: String(proof.mcp.invokedReadOnlyTool), mcpMatches: true,
    };
  })();
  running = operation;
  void operation.finally(() => { if (running === operation) running = null; }).catch(() => undefined);
  return operation;
}
