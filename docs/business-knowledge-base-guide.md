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

## Croydon Waste (details confirmed by the owner, 8 December 2026)

Loaded from `src/core/owner-supplied.ts` and migration `20261208000001_croydon_waste_profile.sql`. **Still inactive until activated in the dashboard.**

| Field | Value |
|---|---|
| Legal entity | London Rubbish Clearance Ltd, registered in England and Wales, company number 16430434. Croydon Waste, Guildford Rubbish Removal and London Rubbish Clearances are its trading names |
| Registered office | c/o SJT Accounting Solutions Ltd, Abbey House, 25 Clarendon Road, Redhill, RH1 1QZ |
| VAT | Registered, 20%, VAT number 531 5366 05 (format checksum valid). Prices have VAT added on top. |
| Phone / WhatsApp | 0203 488 4529 / 07760 212996 |
| Website | www.croydonwaste.co.uk |
| Hours | 24 hours a day, 7 days a week |
| Area | Postcode areas SW, KT, TW, CR, SE, TN, E, W, N, NW |
| Services | Rubbish removal, house clearance, garden waste, office clearance, builders' waste, Christmas tree collection, and other non-hazardous clearance within that scope |
| Not offered | Asbestos, hazardous waste, sharps |
| Payment | Due on receipt of invoice |
| Cancellation | 24 hours' notice; later cancellations incur a £50 fee |
| Waste carrier | Environment Agency upper-tier carrier, broker and dealer CBDU677230 (checked on the public register 8 Dec 2026: company 16430434, expires 4 Nov 2029) |
| Insurance | Public liability cover held; mentioned only if the customer asks |
| Signature | Phone, WhatsApp and website, plus the company disclosure line (trading name, registration, registered office, VAT number) |

**Prices awaiting approval in the dashboard** (from the website, VAT added on top): single item £50, quarter van £150, half van £220, three-quarter van £290, full van £400, kerbside Christmas tree from £30. For example, a half van is quoted as £264 including £44 VAT.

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
