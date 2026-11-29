# Switchback sample applications

Both examples are separate Vite applications. They use the same reusable `@switchback/flagsmith-adapter` package and the official Flagsmith JavaScript SDK. Neither has a local mock flag provider or fallback configuration.

Copy each `.env.example` to `.env.local`, then set its Flagsmith API URL and real development environment key. Each app needs these default boolean flags in the same Flagsmith project:

| Application | Required flags | Deliberately seeded interaction |
| --- | --- | --- |
| Checkout (`http://127.0.0.1:4175`) | `checkout_v2`, `tax_summary` | The sample order fails only when both flags are enabled. |
| Collaboration (`http://127.0.0.1:4176`) | `inline_comments`, `mention_delivery` | Posting the sample comment fails only when both flags are enabled. |

The bugs are intentional, deterministic, and use only synthetic local data. The flags must be evaluated by your configured Flagsmith instance. The Switchback runner blocks non-GET requests, so these examples keep the interactions local to the page.

From the repository root, start one example with `npm run dev:checkout` or `npm run dev:collaboration`. Save an assertion-based journey in Switchback, then use the example's URL and stable `data-testid` selectors. These applications have no credentials, payment processing, email delivery, or external service calls.
