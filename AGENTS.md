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

## WhatsApp invariants

- When adding a WhatsApp turn state or transition, update `src/core/wa/state-machine.ts` **and** the `wa_turn_transitions` seed in `20261209000001_whatsapp.sql`. A test compares them.
- `WaRepository` has memory and Supabase implementations (`supabase-wa-repository.ts`) that must stay in step.
- Every business defaults to automation mode 1 and sandbox. Modes 2/3 need owner authorisation (`modeAuthorisedBy`); live needs `authoriseLive`. The DB triggers enforce both.
- `NEVER_AUTOMATIC` actions (complaints, discounts, refunds, legal, payment details, etc.) can never be enabled for automation.
- Automatic sends go through the same send engine and DB approval/send triggers as manual ones. Re-check opt-out, the kill switch, control and the 24-hour window at send time.
- Only Meta can mark a template APPROVED. Owner edits reset it to DRAFT.
- "Accepted" means Meta returned a message id. Never present it as delivered.

## Code layout

`src/core` is pure and runs in browser, Node and Deno. Use `.ts` import extensions and no Node-only APIs. The `Repository` interface has two implementations (memory and Supabase) that must stay in step.

Use British English in user-facing text.
