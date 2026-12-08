# Estimated running costs (WhatsApp)

All figures are **estimates**. Real costs show up in Meta's billing and in the Analytics page (AI usage per business). Check the sources before budgeting.

## 1. Meta WhatsApp charges

Meta charges **per delivered message** (since 1 July 2025), by category and recipient country:

- **Service messages** — free-form replies inside the 24-hour window after a customer writes. From 1 October 2026, Meta's pricing page states each number gets a monthly allowance of free service messages (1,000 at the time of writing) and charges for service messages beyond it. **Verify the allowance and the UK service rate on Meta's rate card**: we could not confirm the UK service rate, so the table below assumes it is similar to the utility rate.
- **Utility templates** (follow-ups, reminders outside the window). From 1 October 2026 utility templates sent inside an open window are billed as service.
- **Marketing templates** — not used automatically by this system.
- Conversations started from Click-to-WhatsApp ads or Facebook Page buttons get a free entry-point window (Meta currently states up to 7 days; check the current terms).

UK rates published by third parties at the time of writing differ, and Meta raised UK marketing rates on 1 July 2026:

| Source | Marketing | Utility |
|---|---|---|
| useinvent.com | £0.0458 | £0.0159 |
| SleekFlow | $0.0635 | $0.022 |
| ManyChat | $0.0608 | $0.0253 |

We use **£0.016–£0.020** per utility (and, as an assumption, per chargeable service) message.

## 2. AI (Anthropic)

Same assumptions as the email channel (`docs/estimated-running-costs.md`): Haiku 5.5 classify + Sonnet 5.5 draft ≈ **$0.012 per AI turn**, half the input from cache. A typical WhatsApp conversation has about **2 AI turns** (batching keeps this low) ≈ **$0.024 ≈ £0.019** at 0.8 £/$. Photo analysis, if switched on, adds image tokens (allow roughly +25%). Automatic follow-ups from templates use no AI.

## 3. Monthly estimate per WhatsApp number

Assumptions per conversation: 3 replies from us inside the window, 0.3 template follow-ups outside it, 2 AI turns. One number (the free service allowance is per number, so several numbers spread the volume and cost less).

| Conversations / month | Service messages (free allowance 1,000) | Template messages | Meta cost | AI cost | **Total** |
|---|---|---|---|---|---|
| 100 | 300 (all free) | 30 | £0.48–£0.60 | ≈ £1.90 | **≈ £2.40–£2.50** |
| 500 | 1,500 (500 chargeable) | 150 | £10.40–£13.00 | ≈ £9.60 | **≈ £20–£23** |
| 1,000 | 3,000 (2,000 chargeable) | 300 | £36.80–£46.00 | ≈ £19.20 | **≈ £56–£65** |
| 5,000 | 15,000 (14,000 chargeable) | 1,500 | £248–£310 | ≈ £96 | **≈ £344–£406** |

If service messages turn out cheaper than utility in the UK, the Meta column falls accordingly. Before 1 October 2026 service messages were free.

## 4. Other costs

| Item | Cost |
|---|---|
| Supabase | Already needed for email; WhatsApp adds a few thousand rows and Edge Function calls a month. A paid plan is advisable in production. |
| Deepgram (optional) | Per minute of audio — check Deepgram's current pricing; off by default |
| Meta Business verification, numbers | No Meta fee for the API itself; a phone line per new number if you don't reuse existing ones |
| AI budget cap | The existing monthly AI budget (Settings) covers both channels and stops AI processing when reached |

## Sources

- https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing
- https://www.useinvent.com/whatsapp-pricing/united-kingdom
- https://sleekflow.io/en-gb/blog/whatsapp-business-price
- https://help.manychat.com/hc/en-us/articles/14281380243740
