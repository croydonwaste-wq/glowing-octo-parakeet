# Data protection assessment (UK GDPR)

This is a working assessment to help you, as the controller, complete your own records. It is not legal advice. Have it reviewed before going live.

## Processing described

| Item | Detail |
|---|---|
| Controller | Each trading business, or the group company that operates them. **To be confirmed by you.** |
| Purpose | Responding to customer enquiries, quotations, bookings, complaints and supplier correspondence received by email |
| Data subjects | Customers, prospective customers, suppliers, other correspondents |
| Personal data | Names, email addresses, phone numbers, postal addresses and postcodes, vehicle registrations, property details, photos sent by customers, message content. Possibly special category data if a customer volunteers it (for example health information in a complaint). |
| Lawful basis (suggested) | Legitimate interests and/or steps prior to a contract (Art. 6(1)(b)/(f)) for replying to enquiries. Record a legitimate interests assessment. |
| Recipients / processors | Supabase (database and hosting); Anthropic (Claude API, which processes email text to classify and draft); Google or Microsoft (your existing mailboxes); Telegram, if used for alerts (no personal data is sent) |
| International transfers | Depend on the Supabase region you choose and on Anthropic's processing locations. **Check each provider's current Data Processing Addendum and transfer mechanism (UK IDTA / Addendum or adequacy) and sign them before going live.** |

## Data minimisation in the design

- **No historical import.** Only mail arriving after an inbox is connected is processed, unless you switch historical processing on.
- **Redaction before AI.** Card numbers, sort codes, account numbers, CVVs, National Insurance numbers and passwords are redacted before text is sent to Claude.
- **Limited context.** Only the 6 most relevant thread messages, and only the receiving business's profile.
- **No personal data in alerts.**
- **No marketing.** Follow-ups are service reminders about the customer's own enquiry. "Do not contact" stops them. Marketing would need PECR-compliant consent and is not built.

## Retention (to decide)

No automatic deletion is built yet. **You need to choose retention periods**. A typical starting point would be enquiries that did not become customers deleted after 12–24 months, and customer records kept for 6 years for accounting. Retention would then be implemented as a scheduled job. Until then, data stays in Supabase indefinitely.

## Data subject rights

- Emails asking for access, deletion or correction are detected (`data_protection_request`), marked high risk and sent to you. The AI does not answer them.
- Access and erasure must currently be handled manually in Supabase. Search by the customer's email address across `email_messages`, `drafts`/`draft_versions`, `outbound_messages` and `customers`. The audit log is append-only, so record erasure decisions there.

## Security measures

See [security-and-access-control.md](security-and-access-control.md). In summary:
- role-based access with RLS;
- secrets in Vault and environment secrets;
- an append-only audit log;
- separate read and send permissions;
- sandbox by default.

## AI-specific points

- Emails are processed by Anthropic's API under your Anthropic account. Review Anthropic's commercial terms and data retention settings for your account.
- Under the commercial API terms, customer emails are not used to train models. **Confirm this in the terms applying to your account.**
- Every reply is reviewed by a person before sending. There is **no solely automated decision-making** with legal or similarly significant effect (Art. 22).
- Consider telling customers in your privacy notice that you use software, including AI tools, to help draft replies, which are reviewed by staff.

## Actions for you before go-live

1. Name the controller(s) and update your privacy notices.
2. Sign the DPAs with Supabase and Anthropic, and confirm the hosting region.
3. Record the legitimate interests assessment.
4. Decide retention periods.
5. Decide who handles data subject requests.
6. Turn on MFA for dashboard users.
