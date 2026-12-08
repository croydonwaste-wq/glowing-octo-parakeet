# Conversation management guide

## Batching

Customers often send several short messages. The agent waits until the customer has been quiet for the **quiet period** (default 10 s, owner-adjustable 0–60 s) before replying, but never longer than the **maximum wait** (default 60 s) from the first message. Emergency wording skips the wait. One reply answers the whole batch.

If the customer writes again after a reply is drafted but before it is sent, the draft is superseded (its approval cancelled) and the reply is rewritten including the new message.

## Conversation stages

new enquiry → awaiting information → qualified lead → quotation prepared → quotation sent → quotation accepted → booking proposed → booking confirmed → job completed → invoice sent → payment received → review requested → closed (or unsuccessful).

The AI may suggest stages up to "quotation accepted". Only a person (or the system after a real send) can set booking confirmed, job completed, payment received, review requested, closed or unsuccessful.

## Memory

Each conversation keeps a summary, known facts (postcode, waste type, fault code…), tags, photo count, complaint flag and confirmed booking. Identifiers are kept only if they appear in the customer's own words, so the AI cannot invent them.

## Who is in control

| Control | Meaning |
|---|---|
| AI assisting | AI drafts; may send automatically if the mode and permissions allow |
| Drafts only | AI drafts; never automatic for this conversation |
| Handled by a person | AI does nothing; new messages are recorded and you are alerted |

A conversation becomes **handled by a person** when you press *Take over*, when the customer asks for a person, or when you reply from the WhatsApp Business app (coexistence). Only *Return to AI* hands it back.

## Pauses and the emergency stop

- Pause AI for one customer, one business, or everything (**Emergency stop**, any approver can switch it on, only the group owner can switch it off).
- Paused messages are recorded and held; nothing is lost.

## Opt-outs

"STOP", "unsubscribe", "don't message me" and similar opt the customer out immediately: follow-ups are cancelled, pending replies superseded, and no further messages (including templates) can be sent — the database refuses them. Only an opt-out confirmation is allowed. You can record or withdraw an opt-out by hand.

## 24-hour window

Free-text replies are allowed only within 24 hours of the customer's last message. After that, only Meta-approved templates. The conversation header shows when the window closes.

## Follow-ups, reminders, reviews

| Trigger | When | Notes |
|---|---|---|
| Quote sent | 48 h, then once more 5 days later | Maximum two. Cancelled if the customer replies, books, opts out or the conversation closes |
| Details requested | 24 h | |
| Commercial proposal | 72 h | |
| Appointment reminder | Time you set when confirming a booking | Only for confirmed, not-cancelled bookings |
| Review request | 2 h after you mark the job completed | Every completed job (no cherry-picking), never with an incentive, not while a complaint is open |

Each becomes a message that is automatic only in mode 3 with that action switched on and an approved template (or the window still open); otherwise it waits in your approval list.

## Emergencies

Gas smell, carbon monoxide, dangerous electrics, serious leaks, and stranded on a fast road: critical priority and an immediate alert. If you have approved the fixed safety texts **and** switched on immediate sending, the safety text is sent at once, followed by "This is our automated assistant. We've alerted the team, but we can't guarantee attendance — in danger, always call 999."

## Voice notes, photos, documents

Voice notes are transcribed only if switched on (Deepgram, EU). Unclear transcripts hold the reply. Photos are analysed only if switched on. Documents from customers are scanned for dangerous file types; blocked files are flagged and never opened by the AI.
