# Flagsmith tooling verification

Last verified: 2026-11-29 against the local, genuine Flagsmith open-source server (`v2.295.2`) at `http://127.0.0.1:8000`.

## Verified capabilities

The read-only verifier at [`scripts/verify-flagsmith-tooling.mjs`](../scripts/verify-flagsmith-tooling.mjs) uses two official Flagsmith tools against the same sandbox:

- **Flagsmith CLI `v2.0.0`**: `flag list --json` and `evaluate --identity switchback-playground --json`.
- **Flagsmith MCP server from the main Flagsmith repository, pinned to `v2.295.2`**: initializes the current server over Streamable HTTP, lists its tools, and calls the read-only `list_project_features` tool.

The verifier compares both tools' results with a direct Management API read. All three sources returned the same states: `checkout_v2=true`, `inline_comments=true`, `mention_delivery=false`, and `tax_summary=false`. It performed no writes and records no credentials. By default, the sanitized result is stored at `outputs/flagsmith-tooling/flagsmith-tooling-proof.json`. Set `SWITCHBACK_TOOLING_OUTPUT_DIR` to select another output directory (relative paths are resolved from the project root).

On first use, the verifier supports Apple Silicon macOS and bootstraps the official `v2.0.0` CLI into the private `.switchback/tooling/flagsmith-cli-v2.0.0/` directory. It retrieves the release checksum list and, if needed, the Darwin ARM64 archive (limited to 30 MiB), verifies the pinned SHA-256 digest, then extracts the CLI. The verified archive can be reused offline after the checksum list is fetched. Other platforms fail with an explicit supported-platform message. Keep this private directory and `.switchback/playground-credentials.json` out of source control. The verifier requires the local playground credentials file to be an owner-only regular file and rejects an environment whose name does not identify it as a non-production sandbox.

Run the verifier from the project root with:

```sh
node scripts/verify-flagsmith-tooling.mjs
```

It requires the local Flagsmith server, the private credentials file created by playground setup, and `uvx` plus network access to the pinned official MCP source if it is not already cached. Set `SWITCHBACK_UVX` to specify the executable; otherwise it searches `PATH`, `/opt/homebrew/bin/uvx`, and `/Library/Frameworks/Python.framework/Versions/3.12/bin/uvx`. The CLI key is supplied to its child process through a host-scoped environment variable; the MCP token is supplied through the server process environment. Neither key appears in the command line or verification report. Before starting MCP, the verifier checks that its loopback port is free and refuses to continue if occupied. It starts only its own MCP child, stops and waits for that process on normal completion, and handles SIGINT/SIGTERM by stopping that child and writing a sanitized blocker report.

## Scope and limits

This proves genuine, read-only CLI and MCP connectivity, feature listing, and synthetic identity evaluation against the live local instance. It does not prove a feature mutation, replay, automated failure isolation, workaround verification, or the complete Switchback investigation journey. Switchback exposes this verifier through Settings → Run Flagsmith tooling check. The local API invokes the same script with a private output directory and returns only sanitized results. The MCP process is intentionally temporary and is stopped after each check.

The verifier writes a sanitized blocker report if a step fails. It does not change feature values, projects, environments, or identities.

## Official references

- [Flagsmith CLI repository and installation](https://github.com/Flagsmith/flagsmith-cli)
- [Flagsmith CLI documentation](https://flagsmith.github.io/flagsmith-cli/)
- [Flagsmith CLI releases](https://github.com/Flagsmith/flagsmith-cli/releases)
- [Official Flagsmith MCP deployment guide](https://github.com/Flagsmith/flagsmith/blob/main/docs/docs/deployment-self-hosting/mcp-server.md)
- [MCP package at the verified Flagsmith server tag](https://github.com/Flagsmith/flagsmith/tree/v2.295.2/mcp)
