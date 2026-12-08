# Business knowledge base guide

Each business has its own profile, knowledge base and pricing rules. The AI sees **only the business that received the email**.

## The businesses set up so far

These 19 businesses are loaded from the brief. **All are inactive.** Nothing is processed for a business until you activate it.

| Business | Type | Domain found in your website repositories |
|---|---|---|
| London Rubbish Clearances | Household waste | londonrubbishclearances.co.uk |
| Croydon Waste | Household waste | croydonwaste.co.uk |
| Brighton Waste Clearance | Household waste | brightonwasteclearance.co.uk |
| Guildford Rubbish Removal | Household waste | guildfordrubbishremoval.co.uk |
| Kingston Waste Clearance | Household waste | — |
| Rubbish Collection Medway | Household waste | rubbishcollectionmedway.co.uk |
| Kent Waste Collection | Household waste | — |
| Watford Rubbish Clearance | Household waste | watfordrubbishclearance.co.uk |
| Scrap My Car Brighton | Scrap vehicles | scrapmycarbrighton.co.uk |
| Scrap Car Collection Hampshire | Scrap vehicles | scrapcarcollectionhampshire.co.uk |
| Scrap My Car Guildford | Scrap vehicles | scrapmycarguildford.co.uk |
| London Boiler Repair Service | Plumbing and heating | londonboilerrepairservice.co.uk |
| The 24 Hour Plumber | Plumbing and heating | the24hourplumber.co.uk |
| Emergency 24 Hour Plumbers | Plumbing and heating | — |
| Kingston Heating | Plumbing and heating | kingstonheating.co.uk |
| Local Electricians Near Me | Electrical | — |
| Emergency 24 Hour Electrician | Electrical | emergency24hourelectrician.co.uk |
| Rope Access Window Cleaning | Window cleaning | ropeaccesswindowcleaning.co.uk |
| Gutter Cleanings Near Me | Gutter cleaning | guttercleaningsnearme.co.uk |

Domains are stored as **identity markers**, so one business's details can never appear in another's email. Please correct any domain that is wrong, and add phone numbers and other names that belong to each business.

## Croydon Waste (details supplied 8 December 2026)

Loaded from the owner's details (`src/core/owner-supplied.ts`, and migration `20261208000001_croydon_waste_profile.sql`). **Still inactive.**

| Field | Value |
|---|---|
| Registered name / company number | London Rubbish Clearances LTD / 16430434 |
| VAT | Registered, 20%, VAT number 531 5366 05 (format checksum valid) |
| Phone | 020 8798 2063 |
| Website | www.croydonwaste.co.uk |
| Area | Postcode areas SW, KT, TW, CR, SE, TN, E, W, N, NW |
| Not offered | Asbestos, hazardous waste, sharps |
| Payment terms | Payment is due on receipt of invoice |
| Writing style | Friendly, professional and concise |
| Signature (proposed) | Kind regards / Croydon Waste / 020 8798 2063 / www.croydonwaste.co.uk |

**Proposed, not approved:** the van-load prices and the £30 kerbside Christmas tree price from the website. These are not used until approved in the dashboard; their VAT treatment is unconfirmed.

**Still needed:** services offered; waste carrier registration; opening hours wording; booking and cancellation wording; which phone/WhatsApp numbers to show (the website uses 0203 488 4529 and 07760 212996); insurance wording; registered office address.

## Profile fields

Fill in only what is true and verified. **A blank field is never invented**: the AI simply won't mention it.

- **Trading name, registered name, company number.** Copy them from Companies House.
- **VAT status**: registered, not registered, or not set. If registered, add the rate and VAT number.
- **Contact details**: email, phone, WhatsApp, website, opening hours, service area.
- **Services offered** and **services NOT offered**. The second list stops the AI promising work you don't do.
- **Licences and registrations.** For waste and scrap businesses, the waste carrier registration must be entered exactly as issued. The AI never states one that isn't here.
- **Accreditations**: Gas Safe, NICEIC and so on. Same rule.
- **Insurance, payment terms, booking policy, cancellation policy, customer service policy, escalation rules.**
- **Writing style**, for example "friendly, short, no exclamation marks".
- **Email signature.** It is added exactly as written to every reply.

## Knowledge entries

Use these for FAQs, policies and notes, for example:

- "We need parking within 20 metres."
- "We don't take asbestos, paint or gas bottles."
- "Commercial customers receive a waste transfer note."

Each entry has a type (faq, policy, service, template, note) and an **Approved** switch. Only approved entries reach the AI. Every edit makes a new version, and the change is audited.

## Activation checklist

The Businesses screen warns you about each of these before you activate:

- VAT status not set, or VAT rate missing.
- No phone number or signature.
- No approved pricing rules. Every price would then come to you.
- For waste and scrap businesses, no waste carrier or operator licence recorded.

To activate, tick the confirmation box and press **Activate**. To stop processing a business at any time, press **Deactivate**.
