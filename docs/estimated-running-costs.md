# Estimated running costs

All figures here are **estimates**. AI cost is measured per call once the system runs (Analytics page, `ai_usage` table). Replace these estimates with measured figures after the first weeks.

## AI (Anthropic Claude API)

List prices used, as of 2026-11-03, in USD per million tokens (input / output):
- Claude Opus 5.5: $4 / $20 (cache read $0.20)
- Claude Sonnet 5.5: $2 / $10
- Claude Haiku 5.5: $0.10 / $0.50

Check https://platform.claude.com/docs/en/about-claude/pricing before budgeting.

The per-email figures assume:
- classification at about 2,500 input and 400 output tokens;
- drafting at about 5,000 input and 600 output tokens (business profile, knowledge, thread and email);
- half the input served from the prompt cache.

They are calculated with `estimatePerEmail()` in `src/ai/cost.ts`.

| Setup | Per email | 300 emails/month | 1,000/month | 3,000/month |
|---|---|---|---|---|
| Haiku classify + **Opus 5.5** draft (default) | ≈ $0.023 | ≈ $6.85 | ≈ $22.84 | ≈ $68.51 |
| Haiku classify + **Sonnet 5.5** draft | ≈ $0.012 | ≈ $3.48 | ≈ $11.59 | ≈ $34.76 |
| Default, with no cache hits | ≈ $0.032 | ≈ $9.74 | ≈ $32.45 | ≈ $97.35 |

Notes:
- Emails filtered before the AI cost nothing: auto-replies, bulk mail, duplicates and inactive businesses.
- Regenerating a draft costs about one more drafting call.
- Follow-ups cost one drafting call each.
- The **monthly AI budget** in Settings (default £50) stops AI processing when reached. Emails are still recorded. The USD→GBP conversion uses the `USD_TO_GBP` setting (default 0.8), which you should update.
- Thinking tokens, where the model uses them, are billed as output and may add to the drafting figure. This is why the real measured cost matters.

## Infrastructure

Prices for these services change, so check each provider's current pricing page. No figures are quoted here because they could not be verified at the time of writing.

| Service | Needed? | Notes |
|---|---|---|
| Supabase | Yes | A free project is enough for testing. For production, a paid plan is advisable: free projects pause when inactive, and paid plans include backups. Usage here is small (a few thousand rows a month; Edge Function calls every 5 minutes plus one per email). |
| Google Cloud (Pub/Sub, Gmail API) | If using Gmail | The Gmail API has no charge. Pub/Sub has a free monthly allowance, which this volume of push notifications is expected to stay within. |
| Microsoft Graph | If using Microsoft 365 | No charge for the mail API. Uses your existing Microsoft 365 licences. |
| Google Workspace / Microsoft 365 mailboxes | Already paid | No change |
| Dashboard hosting | Yes | Static hosting; free tiers of common hosts are usually sufficient |
| Telegram alerts | Optional | Free |
| Domain for Message-IDs | Use one you already own | No extra cost |

## One-off effort (your time)

- Entering verified business details, prices and policies: roughly 30–60 minutes per business.
- Google and Microsoft app setup: a few hours for the administrator, once.
- If you connect personal @gmail.com inboxes via an External Google app, Google's verification of restricted scopes may involve a third-party security assessment with its own cost and timescale. Workspace domains using an Internal app avoid this.
