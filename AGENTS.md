# Notes for coding agents

## Commands

- `npm test`: Vitest. All suites must pass, including `tests/database.test.ts`, which runs the SQL migrations on PGlite.
- `npm run typecheck` / `npm run build`
- `node scripts/sync-functions.mjs`: copies `src/{core,ai,providers,server}` into `supabase/functions/_shared/app`, which is git-ignored. Run it before `deno check` or deploying functions.

## Invariants (do not weaken)

- Nothing is sent without an approval whose `contentHash` matches the current draft version. This is checked in `verifyApproval` (code) **and** in DB triggers (`approvals`, `send_records`, `email_messages` state trigger).
- Any change to an email's final content creates a new immutable `DraftVersion`. Never mutate a version.
- Prices come only from `calculateQuote` and approved rules, or from an owner-typed price. The AI schemas must never gain a price field. `checkDraft` blocks unexplained money.
- Sandbox is the default. `sendingMode: "live"` requires `liveSendingAuthorisedAt`, which can only be set via the `authorise_live_sending` RPC.
- Read and send OAuth grants stay separate.
- Notifications carry no customer personal data.
- When adding an email state or transition, update `src/core/state-machine.ts` **and** the `email_state_transitions` seed in the migration. A test compares them.
- Business data must never cross businesses. Keep `identityMarkers` checks and the cross-business pricing guard.

## Code layout

`src/core` is pure and runs in browser, Node and Deno. Use `.ts` import extensions and no Node-only APIs. The `Repository` interface has two implementations (memory and Supabase) that must stay in step.

Use British English in user-facing text.
