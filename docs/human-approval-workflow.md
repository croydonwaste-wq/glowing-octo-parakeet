# Human approval workflow

**No email is ever sent without a person approving the exact final text.** There is no automatic approval, no "auto-send for simple emails", and no approval of a whole batch.

## What is approved

An approval covers one **immutable draft version**. Its SHA-256 fingerprint is calculated over the canonical final email: from, to, cc, bcc, subject, body (with signature), attachment hashes, the quoted total and any booking commitments. The fingerprint is shown under the editor.

The approval also records:
- who approved, and when;
- an expiry (24 hours by default, set in Settings);
- a fingerprint of the conversation at that moment.

## Approval stops being valid when

| Event | Effect |
|---|---|
| Anyone edits the draft (recipients, subject, body) | A new version is created. The old approval is revoked and the new text needs approving. |
| The draft is regenerated | Same as an edit. |
| The customer sends another message in the thread | Approvals in the thread are revoked, because the reply may now be wrong. |
| The approval expires | Approval is needed again. |
| The draft has a "block" (invented price, another business's details, forbidden commitment) | The Approve button is disabled. |
| The approver lacks the approver role for that business | Refused. |
| The sending inbox doesn't match the receiving business | Refused. |

All of these are checked **at the moment of sending** in code (`verifyApproval`). The approval and send-record rules are checked again by database triggers.

## The approval screen

On a phone, the sections are stacked. On a computer they show side by side.

- **Customer email**: sender, recipients, time, full text, and attachments with their scan result.
- **AI summary and checks**: summary, categories, customer type and risk flags. Then the checklist:
  - business identity confirmed;
  - requirements understood;
  - enough information;
  - pricing verified against rules;
  - no unverified availability;
  - history reviewed;
  - no unreviewed financial or contractual commitment;
  - no technical or legal uncertainty;
  - no high-risk flags;
  - passed safety validation.
  Missing information, uncertainties and suggested next steps are listed underneath.
- **Quotation**: lines, total, VAT and assumptions, from the rules engine.
- **Conversation history.**
- **Reply**: editable To/Cc/Bcc, subject and message, with blocks and warnings shown above.

## Review categories

| Category | Meaning |
|---|---|
| Ready for approval | All checks passed |
| Minor clarification | Fine to send, but check, for example, an estimate or a starting price |
| Owner input required | Missing price, missing information, or availability needed |
| High risk | Complaint, legal, refund, bank details, safety, prompt injection, suspicious attachment |
| Insufficient information | The system could not understand the request |

These are categories, **not percentages**. The system does not show invented "confidence" numbers.

## Actions

| Button | What it does |
|---|---|
| Approve & send | Shows a confirmation with recipients, subject and sender, then approves and sends. In sandbox mode it says clearly that nothing will be delivered. |
| Save changes | Appears when you've edited. Creates a new version. You then approve that version. |
| Regenerate / add details | New draft with a tone (shorter, more professional, friendlier, more direct), your confirmed availability, your one-off price, or other instructions. |
| Snooze | Hides the email until a chosen time, then returns it to "awaiting approval". |
| No reply needed | Closes it without replying. |
| Reject draft | Discards the draft with a reason, which is recorded to improve future drafts. |

Assigning an email to another user and marking it closed are also available through the API.

## After sending

- In **live** mode, the email is marked **sent** only when Google or Microsoft confirms it. If the connection times out, the system checks your Sent folder before trying again, so a reply is never sent twice.
- If sending fails, the email shows **sending failed** with the reason, and **Retry send** is offered. The same approval and the same message identity are reused.
- Quote, information-request and booking replies open a **follow-up** reminder. A follow-up is drafted after 48 hours (quotes) or 24 hours (bookings), and it **also needs your approval**. The sequence stops as soon as the customer replies, or when you press Booked, Declined, Do not contact or Stop on the Follow-ups page.

## Notifications

New drafts trigger an alert. Critical and high priority alerts are sent immediately. Others are grouped into a digest sent at most once an hour by the scheduler. Alert text contains **no customer names, addresses or message content**, only the business, category, priority and a link that requires signing in. The supported channel is Telegram (`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`).
