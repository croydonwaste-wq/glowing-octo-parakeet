# Data protection assessment (WhatsApp) — UK GDPR and PECR

This is a working assessment for the controller (each business, or the group if it acts as controller) to review. It is **not legal advice**; have it checked before going live.

## Processing

| Item | Detail |
|---|---|
| Data subjects | Customers and prospective customers who message the business on WhatsApp |
| Data | WhatsApp number, profile name, message text, photos, voice notes, documents, locations, inferred facts (postcode, job details), conversation stage, opt-out status |
| Purposes | Answering enquiries, quoting, booking, service messages, follow-ups about the customer's own enquiry, review requests after a completed job |
| Lawful basis | Legitimate interests / steps at the customer's request before a contract (Art. 6(1)(b) and (f)). Not consent-based marketing. |
| Special category data | Not sought. Photos or messages may incidentally reveal health or similar data; the AI is told not to infer it. |
| Processors | Meta (WhatsApp Cloud API), Supabase (database, functions — choose an EU/UK region), Anthropic (AI — message text, and photos only if switched on), Deepgram (voice notes, EU endpoint, only if switched on), Telegram (alerts without personal data, optional) |
| International transfers | Check each processor's transfer mechanism (UK IDTA / addendum, adequacy) and data-processing terms before going live |

## Risks and measures

| Risk | Measure |
|---|---|
| Customer doesn't know they're talking to AI | Disclosure in the first AI message, enforced by code; honest answer to "are you a bot?"; "speak to a person" always works |
| Sending to the wrong person | Recipient fixed to the conversation's customer (code and database); documents checked against job and phone |
| Mixing businesses | Business isolation in code, triggers and RLS |
| Excessive data to AI | Redaction of card/bank data; photos and voice notes off by default; only what is needed for the reply |
| Marketing without consent (PECR) | Marketing templates never automatic, need recorded opt-in, and are refused for opted-out customers; no bulk sending feature exists |
| Ignoring objections | Opt-out detected before any AI, enforced in the database |
| Review requests seen as selective or incentivised | Sent to every completed job, incentive wording refused |
| Automated decisions with significant effects | None: prices come from published rules; anything else goes to a person |
| Data subject requests | DSAR/erasure wording is flagged high priority for the owner. **Proposed:** an export/erase tool for WhatsApp records (today done by the administrator in the database) |
| Retention | **Proposed:** a retention period (e.g. 2 years after last contact, or as your accountant/regulator requires for waste records) and a scheduled deletion job. Not built yet. |
| Breach | Audit log of every action; tokens in Vault; RLS; no client writes |

## Before going live

1. Update each business's privacy notice to cover WhatsApp, AI assistance and the processors above.
2. Sign or accept data-processing terms with Meta, Supabase, Anthropic (and Deepgram if used).
3. Decide and configure retention.
4. Record this assessment in your records of processing.
