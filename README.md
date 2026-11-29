# Switchback

Record a passing browser journey, reproduce a feature-flag failure, and verify a configuration workaround against genuine self-hosted Flagsmith.

Switchback uses Flagsmith's Management API to temporarily change an explicitly approved sandbox and the official JavaScript SDK to verify what the sample application actually evaluated. It runs real Chromium journeys, compares repeated outcomes, reduces the failing configuration, and saves screenshots and an exportable investigation report.

## Start Switchback

After the one-time native setup below, start the interface, local API and both sample applications from this directory:

```sh
npm run dev
```

Open http://127.0.0.1:4173 and select **Launch interactive playground**. Switchback starts the installed Flagsmith API and its existing local database services if needed, verifies the sandbox, and connects internally. No API key entry is required. The workspace starts empty; developer acceptance history is stored separately.

Do not run a second copy while ports 4173–4176 or 8000 are occupied. The launcher reports conflicts rather than selecting different ports.

## Try the complete workflow

1. Launch the playground, then choose **Record browser journey** in the walkthrough.
2. Name the journey and use `http://127.0.0.1:4175/` as the application address. Start recording.
3. In the opened Northfield checkout, click **Place sample order**. The original configuration displays `Order confirmed · sample order SWB-1042`.
4. Enter that success text in Switchback and select **Stop & save**. Use **Resume walkthrough** or the Help button to return to the guide.
5. Select **Run guided investigation**. Watch repeated baselines, candidate failure, reduction, and fresh workaround replays. Inspect the individual browser captures and download the evidence report.

The Northfield defect is deliberately seeded for demonstration: enabling `tax_summary` while `checkout_v2` is enabled breaks its total calculation. The guided candidate also changes `inline_comments`, which does not cause this checkout failure. Reduction distinguishes the relevant change; the workaround restores `tax_summary` while retaining the unrelated candidate change. These are actual SDK evaluations and browser executions, not prerecorded experiment rows.

The conclusion is a **1-minimal failure-inducing change relative to the tested baseline**, not a global causal proof. Results that are inconsistent, interrupted, or exceed the experiment budget remain inconclusive or partial.

## Flagsmith is the control plane

| Capability | Actual use in Switchback |
| --- | --- |
| Feature flags | Official browser and server SDKs evaluate the states controlling the sample apps; every replay compares their evaluated results. |
| Flagsmith API | Discovers and verifies the exact sandbox, applies temporary candidates, restores original states and reads them back. |
| Self-hosted Flagsmith | The genuine pinned open-source API, PostgreSQL and Redis run locally as managed components. |
| Remote config | JSON on `checkout_v2` supplies the checkout tax rate and delivery text. Real browser checks confirmed $52.32 for Standard and $50.40 for QA when tax is enabled. |
| Segments | A real Flagsmith segment matches the synthetic `switchback_cohort=qa` trait and overrides the checkout configuration. Select the audience in the recorder; the engine and browser use the same audience. |
| Flagsmith CLI | Official v2.0.0 lists flags and evaluates a synthetic identity in the Settings tooling check. |
| Flagsmith MCP server | The official server initializes, discovers its tools, and executes read-only `list_project_features` against the same sandbox. |

In **Settings → Run Flagsmith tooling check**, CLI and MCP results are compared with the real Management API. Credentials stay server-side; the MCP process stops after each audit. See `docs/flagsmith-tooling.md` for reproduction and platform support. Browser SDK identity evaluations are transient and restricted to the expected synthetic identity and traits; browser-originated Management API writes remain blocked.

The nine-experiment workflow is controlled failure investigation. It does not claim use of Flagsmith's separate A/B experimentation product or Flagsmith Cloud.

## Architecture and Flagsmith integration

- One Switchback interface: React/Vite on 4173, local Express API on 4174.
- Two sample applications: checkout on 4175 and collaboration on 4176.
- Official Flagsmith API on loopback port 8000, PostgreSQL 15 on 55432, Redis on 6379.
- Pinned upstream: `v2.295.2`, commit `5369ece3ff3aefbd021d2496f82a7ce0e9cd04d6`, from https://github.com/Flagsmith/flagsmith.
- Native runtime: `.switchback/runtime/flagsmith-v2.295.2/`, including upstream licensing. One Gunicorn worker with two threads limits memory usage.
- Reusable SDK evaluation bridge: `packages/flagsmith-adapter/`. See `examples/README.md` for integration with another app.
- Secrets: owner-only server files `.switchback/flagsmith.env` and `.switchback/playground-credentials.json`. Only the client environment key belongs in browser code. Neither management nor server environment keys are delivered to the browser.
- User evidence: `.switchback/workspace/`. Previous developer evidence: `.switchback/evidence-workspace/`. Both are excluded from version control.

External Flagsmith connectivity remains available through **Connect my application**. Use an isolated non-production environment; provide its credentials and explicitly authorize temporary writes.

## Native installation and limits

The native setup targets Apple Silicon macOS with Homebrew PostgreSQL 15 and Redis, Python 3.12, `uv`, Git and Node.js 24 available. It uses loopback ports 55432, 6379 and 8000. Existing unrelated services on these ports must be stopped by their owner or configured separately; setup refuses to replace them.

```sh
# Install the system prerequisites if they are not already available:
brew install postgresql@15 redis python@3.12 uv
npm ci
npx playwright install chromium
npm run setup:native
npm run dev
```

Setup downloads the exact pinned official API, reconciles its frozen production dependencies, generates private service settings, creates a dedicated `switchback_flagsmith` database, applies upstream migrations, provisions a genuine sandbox and credentials, and configures both samples internally. Existing configured sandboxes are preserved. A database with no matching Switchback ownership marker is never reset or adopted. Setup progress and migration logs remain local under `.switchback/`. Provisioning can resume after an interrupted dependency install or migration. For another independent installation on the same machine, choose an unused dedicated database name with `SWITCHBACK_POSTGRES_DATABASE=switchback_other npm run setup:native`.

A clean source copy was verified on this Mac with newly installed npm/Python dependencies, a separate upstream checkout, an independent database, generated credentials and no copied evidence. Its one-command startup, desktop/mobile controls, real recording and complete nine-experiment investigation all passed. System prerequisite installation on another physical machine and the container route were not exercised; the supported native platform is Apple Silicon macOS. Keep at least 1 GiB free before setup, with additional space for npm and browser downloads. The pinned Flagsmith source and Python runtime occupy about 280 MiB on this Mac, excluding PostgreSQL data.

The repository includes the upstream Docker Compose configuration and a pinned resource-conscious override in `infra/flagsmith/`. The container path has not been executed on this Mac, which has no running Docker engine. It is not the verified demo path. Official deployment guidance: https://docs.flagsmith.com/deployment-self-hosting/hosting-guides/manual-installation and https://docs.flagsmith.com/deployment-self-hosting/hosting-guides/docker.

Switchback is a local developer tool. It is not a multi-tenant hosted service. Recording supports clicks, selected non-sensitive synthetic inputs, and visible-text assertions. Arbitrary private user data and authentication sessions are outside the demo. Application write requests are blocked unless separately acknowledged. Network and browser failures are distinguished from repeated matching assertion failures.

Before mutation, Switchback records the original flag configuration; executions serialize, restore original states, and verify the restoration. Recovery information is persisted for interrupted runs. Never delete `.switchback/` to fix startup: it contains real evidence, credentials and recovery state.

## Vercel public site

`vercel.json` builds with `VITE_SWITCHBACK_HOSTED=1`. This publishes the landing page, an explicitly read-only interactive view of a genuine nine-execution QA investigation, evidence downloads, and local setup instructions. The displayed data is a deliberately selected recorded example, not preloaded user workspace history. The live Flagsmith service, recorder and fresh investigation backend remain local; a separately hosted backend is required for fresh public investigations. No localhost API is silently used by the hosted interface.

## Checks

```sh
npm test
npm run build
npm run test:e2e
# Requires the genuine running local sandbox and sample apps:
npm run test:product
# Also execute the official developer-tools audit through the Settings UI:
SWITCHBACK_VERIFY_TOOLING=1 npm run test:product
# Real remote values, segment targeting, browser totals and restoration:
node node_modules/tsx/dist/cli.mjs scripts/verify-audiences.mts
SWITCHBACK_VERIFY_FULL_FLOW=1 node node_modules/tsx/dist/cli.mjs scripts/verify-recorder-ui.mts
```

The browser regression suite builds an isolated workspace on 4194, including public routing from a hidden checkout folder. The product check drives the actual controls at desktop, tablet and phone widths, including keyboard dialogs, consent, cancellation, replay downloads, reconnect and deletion confirmation. The last command drives the real recorder and complete investigation and exports proof under `outputs/recorder-ui/`. These checks use separate workspaces and do not insert completed journeys or experiment results into the user's workspace. Run the checks sequentially because they share test port 4194.

## Attribution

Flagsmith is developed by Flagsmith and its contributors. Switchback integrates the official open-source API and SDKs and does not claim authorship of upstream code. Preserve the upstream license and notices in any redistribution. Its BSD license is retained in `licenses/Flagsmith-LICENSE.md` and in the downloaded source. Upstream source and license: https://github.com/Flagsmith/flagsmith/tree/v2.295.2.
