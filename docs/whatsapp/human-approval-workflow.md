# Human approval workflow (WhatsApp)

## Default: mode 1 for every business

Every business starts in **mode 1**: the AI drafts, a person approves every message. Raising the mode needs the business owner (not an approver) and the typed phrase "I authorise automatic WhatsApp replies". The time and person are recorded; the database refuses mode 2 or 3 without them.

| Mode | What can be sent without a person (only actions the owner switched on) |
|---|---|
| 1 | Nothing. (Exception: owner-approved emergency safety text, if separately switched on.) |
| 2 | Greeting/disclosure, requests for photos or details, approved FAQ answers, service info, opening hours, how to pay, "a person will reply", opt-out confirmation |
| 3 | Mode 2, plus rule-calculated fixed prices, reminders of confirmed bookings, quote follow-ups, issued documents, review requests, confirmations of owner-confirmed bookings |

The full list with conditions is in `automation-permission-register.csv`.

## Always held for a person, in every mode

Unverified prices, estimates, bespoke pricing, discounts, commercial terms, booking proposals, cancellations, refunds or compensation, complaints, legal or regulatory matters, payment/bank details, technical advice, anything the AI is uncertain about, translations it's unsure of, unclear voice notes, other-business enquiries, possible prompt injection, open complaints, high-risk safety flags, and anything that fails a compliance check. More than the hourly limit of automatic messages per conversation (default 4) also holds.

## Approving

1. Open WhatsApp → the conversation. The suggested reply shows **why it needs you**, anything that **must be fixed**, the quotation, and internal notes (never sent).
2. Edit if needed. Saving creates a new version; any earlier approval is cancelled.
3. **Approve & send** approves exactly the version you see (its content hash). If the customer writes again before it goes, the approval is cancelled and the reply is rewritten with the new message.
4. **Reject** closes it without sending. **Rewrite with instructions** asks the AI again, optionally with availability you've confirmed or a price you set.

Approvals expire (default 120 minutes). Approvers can approve only for businesses they are members of; viewers cannot approve. The database checks the hash, the version, blocks and the approver's role again.

## At the moment of sending, the system checks again

Kill switch, takeover, customer or business pause, opt-out, the 24-hour window, template approval and category, number status and quality, live-sending authorisation, attachment hashes, and — for automatic sends — that the mode and permission are still on. If anything fails, the message is not sent, the approval is cancelled and it returns to the approval list with the reason.

## Notifications

Immediate (dashboard, and Telegram if configured): emergencies, customer asked for a person, critical or high priority messages awaiting approval, failed sends, number quality drops. Others go into the digest. Notifications never contain customer names, numbers or message text.
