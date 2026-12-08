# Quotation rules guide

**The AI never sets a price.** The model only extracts what the customer described: load size, items, hours and so on. The quotation engine (`src/core/quotation.ts`) then applies **your approved pricing rules**. If there is no rule for something, the reply does not mention a price, and the email is marked for your input.

No real prices have been entered for any of your businesses. Each business's pricing is empty until you add it under **Businesses → (business) → Pricing rules**.

## Rule types

| Type | Use for | Example |
|---|---|---|
| Fixed | One exact price for a service | Boiler service £X |
| Starting from | A "from £X" price that must be confirmed | Gutter clean from £X |
| Load band | Waste loads by size | Minimum / quarter / half / full load |
| Per unit | Price per bag, window, bin lift | £X per bag |
| Hourly | Labour with a minimum | £X per hour, minimum 1 hour |
| Item surcharge | Extra per item | Mattress, sofa, fridge |
| Surcharge | Access conditions | Per floor carried, no parking |
| Call-out | Fixed call-out or diagnostic fee | Call-out £X (diagnosis only) |
| Requires photos / site visit / assessment | Jobs that cannot be priced by email | Large clearances, rewires, boiler replacement |
| Manual | Always ask you | Anything unusual |

Every rule has:

- **Service key**: which service it applies to (`*` means any).
- **Key**, for surcharges: what the customer must mention, for example `mattress` or `stairs_per_floor`. These keys are also what the AI looks for.
- **VAT treatment**: price *includes* VAT, *excludes* VAT, or is *outside the scope* of VAT.
- **Approved**: only approved, active rules are used.
- **Version**: every change creates a new version. History is kept and the change is audited.

## VAT

- If the business's VAT status is **not set**, VAT is never calculated and replies don't mention it. This is one of the activation warnings.
- If the business is **not VAT registered**, prices are shown with no VAT.
- If it is **registered**:
  - "includes VAT" prices show the VAT element;
  - "excludes VAT" prices have VAT added at the business's rate, which you must enter. Nothing is assumed: 20% is not filled in for you.

## Quote statuses

| Status | Meaning | What the reply says |
|---|---|---|
| calculated | Every part priced from rules | The exact total |
| estimate | Priced from the customer's description, for example a load size | "We'd estimate £X … we'll confirm the final price once we've seen the details" |
| starting_price | A "from" rule was used | "From £X", subject to confirmation |
| previously_agreed | An earlier email **from the business** in this thread stated the price | That price. It is never recalculated, and the code checks the figure really appears in your sent message |
| needs_information / needs_photos / needs_site_visit / needs_assessment | Something must be known first | Asks for it; no price |
| needs_owner_input / no_rule | No approved rule, or an item without a price | No price. The email waits for you |

## Your own price for one job

In the approval screen, **Regenerate / add details → Your price for this job** lets you give a one-off price. The draft uses exactly that figure. It is **not** saved as a rule.

## Safeguards

- The draft validator blocks approval if the reply contains any amount of money that is not in the calculated quote, or is not your typed price.
- Rules from one business can never price another business's email (`CrossBusinessPricingError`).
- A minimum charge is applied when the total would fall below it.
- Fixed amounts you write into the business's own payment, booking or cancellation policy (for example a £49 late-cancellation fee) may be stated exactly as written.

## Example (demo data only)

The sandbox demo's fictional "Sample Waste Clearance" has *example* prices:

- half load £180, mattress £20, per floor £10, VAT inclusive.
- A request for "a half load and a mattress, second floor" gives an **estimate** of £210, including VAT of £35.

These figures are illustrative and are not your prices.
