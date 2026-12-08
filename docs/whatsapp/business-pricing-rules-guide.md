# Business pricing rules guide (WhatsApp)

WhatsApp uses the **same approved pricing rules** as email (`docs/quotation-rules-guide.md`). Prices are calculated by `calculateQuote` in `src/core/quotation.ts`. The AI never produces a price.

## Where a price in a WhatsApp message can come from

1. **Approved rules** (load bands, fixed prices, per-item surcharges, hourly rates, call-outs, minimum charges), using only the inputs the customer gave.
2. **A price the owner types** (when editing a draft or using *Rewrite* with a price). It is recorded as the quotation for that job only.
3. **A price we previously agreed in this conversation**, only if an earlier message from the business really contains it.

Anything else is blocked before it can be sent.

## How the quote is labelled

| Situation | Status | Customer sees | Automatic in mode 3? |
|---|---|---|---|
| Rules matched, photos received, firm estimate | calculated / verified | "The price for that would be £X (including VAT)" | Yes, if the owner switched on *fixed price quote* |
| Waste load estimated from the customer's description, no photos | estimate | "We'd estimate £X, to be confirmed" | No |
| Photo assessment uncertain (heavy materials, partial view, possibly restricted waste, multiple loads) | estimate | Estimate wording | No |
| Starting price only | from | "Prices start from £X" | No |
| No rule for the service | no_rule | No price; "we'll confirm a price once we have the details" | No |

## Photo-based estimates (waste)

With *Let the AI look at customer photos* switched on, Claude Haiku describes what is visible and picks a volume class. Code maps it to your bands (`src/core/wa/photo-estimate.ts`):

| Volume class | Band code |
|---|---|
| single item, small collection | min |
| quarter load | quarter |
| half load | half |
| three-quarter load | three_quarter |
| full load | full |
| multiple loads, insufficient information | none — owner prices it |

The estimate is only "firm" when the photos are clear, the band exists, and there are no heavy materials, no possibly-restricted waste and no stated uncertainty. Otherwise the reply says it is an estimate and waits for you.

## VAT

VAT wording comes from the business's VAT status in its profile. If the VAT status is not confirmed, the quote says so and is never automatic.

## Discounts, special prices, commercial terms

Never automatic, in any mode. The AI is told not to offer them; code detects discount wording and holds the message.
