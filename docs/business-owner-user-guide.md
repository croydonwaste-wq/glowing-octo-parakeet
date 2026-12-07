# Business owner user guide

Mailroom reads your business inboxes, writes a suggested reply to each customer email, and waits for you. **Nothing is sent until you press Approve & send on the exact email**, and while the system is in sandbox mode, not even then.

## Daily use (on your phone)

1. **Open Mailroom.** On your phone, use "Add to Home Screen" and it works like an app.
2. **Overview** shows what needs you. Red **critical** items (gas smells, serious complaints, safety) are at the top. Deal with those first.
3. **Inbox → Needs me** lists everything waiting, most urgent first. Filter by business, priority or search.
4. **Open an email.** You'll see:
   - the customer's message and any attachments (blocked ones are marked; don't open those);
   - a short summary and a **checklist**. Anything with ⚠️ needs your attention;
   - the **quotation**, calculated from *your* price list, never invented;
   - the **reply**, which you can edit directly.
5. **If the reply is right:** press **Approve & send**, check the recipients on the confirmation, and press **Confirm**.
6. **If it needs changing:**
   - Edit the text, then **Save changes**, then approve.
   - Or use **Regenerate / add details** to:
     - make it shorter, friendlier, more professional or more direct;
     - add **availability you have checked** (for example "Thursday between 8 and 10am");
     - give a **price for this job only**;
     - add an instruction.
7. **Other options:** **Snooze** (reminds you later), **No reply needed**, **Reject draft** (tell it why; this helps future drafts).

### What the labels mean

| Label | Meaning |
|---|---|
| Ready for approval | Everything checked out |
| Minor clarification | Fine, but check it, for example an *estimate* based on the customer's description |
| Owner input required | It needs something from you: a price, availability or missing details |
| High risk | Complaint, legal, refund, bank details, safety, a suspicious email or attachment. Read carefully. |
| Insufficient information | It couldn't work out what the customer wants |

### Things the system will never do

- Send anything without your approval.
- Make up a price, VAT, company number, waste carrier number, insurance details or an appointment time.
- Admit fault, offer refunds or compensation, or change bank details.
- Give unsafe advice. For gas, CO, electrical danger or leaks it adds the official emergency guidance at the top.
- Mention that a reply was drafted with AI.

### Bank detail change emails

Treat any email asking you to pay a new account as **possible fraud**. Phone the supplier on a number you already know before changing anything.

## Setting up a business

Go to **Businesses** and choose the business.

1. **Business profile.** Fill in only what is correct: VAT status, phone, hours, area, services you do and *don't* do, licences (for example your waste carrier registration, exactly as issued), policies and signature.
2. **Pricing rules.** Add your prices. See the [quotation rules guide](quotation-rules-guide.md). Tick "I approve this price". Without rules, every price comes to you.
3. **Knowledge base.** Add common questions and answers, and rules such as "we don't take asbestos".
4. **Activation.** Read the warnings, tick the confirmation and press **Activate**. Until then, that business's emails are ignored.

## Follow-ups

When you send a quote or ask a customer for details, the system reminds the customer after a set time (48 hours for quotes, 24 hours for bookings). It **drafts** the reminder for your approval. It stops automatically if the customer replies. On the **Follow-ups** page you can stop a sequence: Booked, Declined, Do not contact, Stop.

## Settings

- **Sending mode.** **Sandbox** means approved emails are recorded but not delivered: use this while you try the system. **Live** delivers them, and only the group owner can switch it on, by typing the confirmation phrase. You can switch back to sandbox at any time.
- **Pause all AI processing.** Stops drafting immediately. Emails are still saved.
- **Monthly AI budget.** Drafting stops for the month when it's reached.
- **Approval valid for.** How long an approval lasts before you'd need to approve again.
- **Connected inboxes.** Connect each inbox ("read only" first), then grant send permission when you're ready. A red status means the inbox needs reconnecting.

## Alerts

You'll get a Telegram message for new drafts. Urgent ones arrive straight away; others are grouped. Alerts never include customer names or message text, just a link to sign in.

## Trying it without connecting anything

Open the dashboard without Supabase configured and it runs as a **demo**. It has two fictional businesses with example prices and sample emails (a quote, a gas smell, a complaint, a fraud attempt and others). On **Overview**, the "simulate an incoming email" buttons add more. Nothing is ever sent. **Settings → Reset demo data** starts again.
