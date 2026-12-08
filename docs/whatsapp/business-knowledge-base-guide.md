# Business knowledge base guide (WhatsApp)

The WhatsApp agent uses **the same business profiles, knowledge entries and pricing rules as the email agent**. There is nothing separate to maintain. See also `docs/business-knowledge-base-guide.md` and `docs/quotation-rules-guide.md`.

## What the AI may use

- The business profile: trading name, services offered and not offered, service area, opening hours, VAT status, accreditations and licences, writing style.
- **Approved** knowledge entries (FAQs, policies, service descriptions). Unapproved entries are ignored.
- The price *vocabulary* (which services, load bands, item and surcharge keys exist), never the prices themselves. Prices are calculated by code.
- The conversation so far, with personal data such as card numbers and bank details redacted, wrapped as untrusted customer content.

## What the AI may not do

- Invent prices, VAT, discounts, availability, arrival times, coverage, accreditations or credentials.
- Give technical instructions beyond the fixed, owner-approved safety texts (gas, carbon monoxide, electrics, water, roadside).
- Pretend to be a person. Every first AI message carries the disclosure text, added by code if the AI leaves it out.

## Per-trade information the agent asks for

The agent asks only for what is missing, based on the business's trade (`src/core/verticals.ts`):

| Trade | Information collected |
|---|---|
| Waste / house clearance | Postcode, type and amount of waste, photos, access (stairs, parking), preferred date |
| Commercial waste | Business name, premises postcode, waste streams, volumes, frequency, current contract end |
| Plumbing / heating | Postcode, problem, boiler make/model, fault code, photos, urgency |
| Electrical | Postcode, problem, property type, photos, urgency |
| Scrap vehicles | Registration, make/model, condition, whether it starts, location, V5C |
| Vehicle recovery | Location, vehicle, problem, destination |
| Window / gutter cleaning | Postcode, property type, number of storeys, frequency |
| Locksmith | See `src/core/verticals.ts` |

## Setting up a business for WhatsApp

1. Complete and verify the business profile (already done for email).
2. Approve pricing rules. For waste, fixed prices can only be sent automatically when photos were received and the load estimate is firm.
3. Add a Google review link to the profile (`reviewLink`) if you want review requests.
4. Read and approve the fixed safety texts (WhatsApp → Automation settings → Batching, limits and safety text).
5. Connect the number (integration guide), stay in mode 1 for at least the first weeks.

## Learning from your edits

When you edit an AI draft, the difference is stored as a **suggestion** (`wa_feedback`). Nothing changes the AI's behaviour until you accept it and update the knowledge base or pricing rules yourself. This keeps learning controlled and reviewable.
