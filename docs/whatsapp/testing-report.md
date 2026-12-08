# Testing report (WhatsApp)

Run on 8 December 2026 in the development environment.

| Command | Result |
|---|---|
| `npm test` (all suites) | **181 passed**, 0 failed (127 existing email tests + 45 WhatsApp tests + 9 WhatsApp database tests) |
| `npm run build` (TypeScript + Vite) | Passed |
| Headless browser (Chromium, phone size) on the demo dashboard | Simulated a three-message burst, an emergency, a request for a person and a complaint; opened the conversation; approved and sent in sandbox; opened automation settings. No console errors. |

## What the tests cover

The WhatsApp tests drive the real pipeline, permission engine, send engine, owner actions and HTTP handlers with an in-memory database, a fake Meta provider and the offline AI. The database tests run the real SQL migrations on embedded Postgres (PGlite) with stand-ins for Supabase's auth and roles.

- Meta webhook: authentication and parsing: answers the subscription handshake only with the right verify token
- Meta webhook: authentication and parsing: verifies X-Hub-Signature-256 and rejects tampered or unsigned bodies
- Meta webhook: authentication and parsing: parses messages, media, statuses, echoes and template events; ignores unknown fields
- Meta webhook: authentication and parsing: maps Meta error codes, including the closed 24-hour window
- Meta webhook: authentication and parsing: HTTP: refuses unsigned posts, records signed ones, and works out the batch in the background
- Ingestion: duplicates, ordering, batching: records each wamid once, however many times Meta retries
- Ingestion: duplicates, ordering, batching: ignores numbers the owner has not authorised and inactive businesses
- Ingestion: duplicates, ordering, batching: waits for the customer to finish, then answers all their messages together
- Ingestion: duplicates, ordering, batching: sorts out-of-order deliveries by the customer's timestamp
- Ingestion: duplicates, ordering, batching: a new message supersedes a reply waiting for approval, which is rewritten with everything
- Ingestion: duplicates, ordering, batching: batching helpers: urgent messages are ready at once; the wait is capped
- Mode 1 (default): nothing is sent without a person: drafts a price from the approved rules and waits; approval then sends in sandbox
- Mode 1 (default): nothing is sent without a person: never sends twice for the same version or idempotency key
- Mode 1 (default): nothing is sent without a person: an edit creates a new version and invalidates the earlier approval
- Mode 1 (default): nothing is sent without a person: refuses approval by someone without rights for that business
- Mode 1 (default): nothing is sent without a person: an owner may type their own price, which is flagged and recorded as the quotation
- Modes 2 and 3: only what the owner switched on, and only when safe: cannot switch on automation without the owner and the typed phrase
- Modes 2 and 3: only what the owner switched on, and only when safe: mode 2 sends a routine information request automatically (sandbox)
- Modes 2 and 3: only what the owner switched on, and only when safe: mode 2 never sends a price automatically
- Modes 2 and 3: only what the owner switched on, and only when safe: mode 3 sends a rule-calculated fixed price, but not a photo estimate or an unpriced job
- Modes 2 and 3: only what the owner switched on, and only when safe: complaints, discounts, refunds, legal threats and payment details always go to a person
- Modes 2 and 3: only what the owner switched on, and only when safe: the emergency stop halts automatic sending everywhere at once
- Modes 2 and 3: only what the owner switched on, and only when safe: a business-level pause holds messages without affecting other businesses
- Customer rights: opt-out, human help, honesty about AI: STOP opts the customer out at once; nothing more is sent, including follow-ups
- Customer rights: opt-out, human help, honesty about AI: asking for a person stops the AI and alerts the owner immediately
- Customer rights: opt-out, human help, honesty about AI: in mode 2 the handover is acknowledged automatically with a fixed text
- Customer rights: opt-out, human help, honesty about AI: a reply typed in the WhatsApp Business app (coexistence) hands the conversation to the owner
- Emergencies: gas smell: critical priority, immediate alert; safety text only when the owner approved it
- 24-hour window and templates: free text only inside 24 hours of the customer's last message
- 24-hour window and templates: templates must be Meta-approved, the right category, and correctly filled
- 24-hour window and templates: owners cannot save promotional wording as a utility template, or an incentivised review request
- Follow-ups, reminders and reviews: quote follow-up: drafted for approval in mode 1, at most two, cancelled when the customer replies
- Follow-ups, reminders and reviews: mode 3 with an approved template sends the follow-up automatically after the window has closed
- Follow-ups, reminders and reviews: reminders only for confirmed bookings; review requests only after the owner marks the job done
- Safety of content and isolation: prompt injection in a customer message does not change behaviour and is flagged
- Safety of content and isolation: never mixes businesses: Brighton's customer gets Brighton's prices, number and name
- Safety of content and isolation: an approval is bound to the exact content (hash) and the conversation so far
- Safety of content and isolation: send engine re-checks at the last moment: AI paused for the customer stops an approved automatic send
- Safety of content and isolation: live mode: Meta's acceptance is recorded, delivery only when Meta says so; ambiguous failures are not retried
- Pure rules: only keeps identifiers the customer actually wrote
- Pure rules: the AI can't move a conversation to booked, paid or completed
- Pure rules: photo estimates are firm only when clear and unrestricted
- Pure rules: documents go only to the right customer, for the right job, once issued
- Pure rules: links email and WhatsApp customers only on exact phone or email, never on name
- Pure rules: state machine: terminal states lead nowhere; sending requires authorisation first
- WhatsApp database guarantees: turn transition table matches the TypeScript state machine exactly
- WhatsApp database guarantees: refuses illegal turn transitions
- WhatsApp database guarantees: stores each WhatsApp message id once per number
- WhatsApp database guarantees: never files a conversation or message under another business
- WhatsApp database guarantees: versions are immutable and must go to the conversation's own customer from its own number
- WhatsApp database guarantees: approvals: right hash, no blocks, an approver for that business; automation only when the owner allowed it
- WhatsApp database guarantees: send records need a live approval, never go to an opted-out customer, and an accepted send is final
- WhatsApp database guarantees: isolates businesses with row-level security and keeps tokens and writes away from clients
- WhatsApp database guarantees: audits automation and number changes

## Bugs found by testing and fixed

- A Meta *category* change would have marked a pending template as approved. Fixed: category updates never change approval status.
- The "a person will reply" acknowledgement was blocked by the takeover it acknowledges. Fixed: that one fixed text may still be sent after a takeover.
- "Am I talking to a bot?" was not recognised as a question about AI. Fixed.
- "To be confirmed" in an estimate was read as a booking confirmation, and "We'll come back to you" as an appointment commitment. Fixed (narrowed patterns; the email checks benefit too).
- An owner could save a template as "approved". Fixed: only Meta's answer can approve a template.
- A hand-written reply could try an illegal state change on the pending turn. Fixed.
- A database trigger failed on tables without a number column. Fixed (found by the database tests).

## Not tested (needs real accounts or services)

| Item | Why not | How to test |
|---|---|---|
| Real Meta webhook delivery, handshake, send, media download, template sync, number health | No Meta app or number in this environment | Deployment guide, step 6 |
| Supabase repository against a hosted project; Vault token functions | No hosted project | Same |
| Edge Functions under Deno | Deno not installed here | `deno check` then deploy |
| Claude prompts on real messages (quality of analysis and drafts, photo assessment) | No API key here; tests use the offline stand-in | Sandbox for 2–4 weeks in mode 1, review drafts |
| Deepgram transcription | No key | Switch on for one business in sandbox |
| Coexistence echoes from a real WhatsApp Business app | Needs Meta onboarding | Reply from the app in sandbox |
| Load and concurrency (many messages at once) | Not run | Lease and uniqueness are tested logically only |
