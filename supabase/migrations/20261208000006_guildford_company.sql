-- Guildford Rubbish Removal, confirmed by the owner on 8 Dec 2026: a trading name of London Rubbish Clearances LTD (the same
-- company as Croydon Waste), so the company number, registered office, VAT number and waste carrier registration are that
-- company's. Prices include VAT (no VAT on top). Late cancellation fee £50. Wait and load priced on the same load sizes as
-- the price leaflet, £400 for a full caged van, depending on weight.

update public.businesses set profile = profile || jsonb_build_object(
  'registeredName', 'London Rubbish Clearances LTD',
  'companyNumber', '16430434',
  'registeredOffice', '566 Streatham High Road, London SW16 3QQ',
  'vatStatus', 'registered',
  'vatNumber', '531 5366 05',
  'vatRateBp', 2000,
  'licences', jsonb_build_array('Environment Agency registered upper-tier waste carrier, broker and dealer, registration number CBDU677230'),
  'cancellationPolicy', 'Cancellations before the day of collection are free. Cancellations with less than 24 hours'' notice incur a cancellation fee of £50.',
  'signature', E'Kind regards,\nGuildford Rubbish Removal\n01483 363 013\nwww.guildfordrubbishremoval.co.uk\n\nGuildford Rubbish Removal is a trading name of London Rubbish Clearances LTD. Registered in England and Wales, company number 16430434. Registered office: 566 Streatham High Road, London SW16 3QQ. VAT number 531 5366 05.'
), version = version + 1, updated_at = now()
where slug = 'guildford-rubbish-removal';

insert into public.pricing_rules (id, business_id, service_key, label, kind, vat_treatment, amount_pence, bands, minimum_charge_pence, internal_note, active, approved)
select '7c1d4b63-7b60-4d66-8a1f-1dab2e3f8c05', id, 'wait_and_load', 'Wait and load by caged van load', 'load_band', 'inclusive', null,
  '[{"code":"min","label":"Minimum (one bulky item or a few bags)","pricePence":7000},{"code":"quarter","label":"Quarter van","pricePence":14000},{"code":"half","label":"Half van","pricePence":21000},{"code":"three_quarter","label":"Three-quarter van","pricePence":29000},{"code":"full","label":"Full caged van","pricePence":40000}]'::jsonb,
  7000, 'Owner confirmed 8 Dec 2026: £400 for a full caged van load, depending on weight; other load sizes as the price leaflet. Prices include VAT.', true, false
from public.businesses where slug = 'guildford-rubbish-removal' on conflict (id) do nothing;
