-- Customer inboxes supplied by the owner on 8 Dec 2026. All are Microsoft 365 (MX records point to
-- *.mail.protection.outlook.com). They start DISCONNECTED and unauthorised: nothing is read until the
-- owner signs in with Microsoft from Settings → Connected inboxes, and each business stays inactive
-- until the owner activates it.
-- Two addresses were corrected to the domains that exist in DNS: "watfordrubbishclearances" →
-- watfordrubbishclearance, "guttercleaninsnearme" → guttercleaningsnearme.
insert into public.email_accounts (business_id, provider, address, display_name)
select b.id, 'microsoft', v.address, b.name
from (values
  ('london-rubbish-clearances', 'admin@londonrubbishclearances.co.uk'),
  ('guildford-rubbish-removal', 'hello@guildfordrubbishremoval.co.uk'),
  ('rubbish-collection-medway', 'hello@rubbishcollectionmedway.co.uk'),
  ('the-24-hour-plumber', 'hello@the24hourplumber.co.uk'),
  ('watford-rubbish-clearance', 'hello@watfordrubbishclearance.co.uk'),
  ('gutter-cleanings-near-me', 'support@guttercleaningsnearme.co.uk'),
  ('kingston-heating', 'hello@kingstonheating.co.uk')
) as v(slug, address)
join public.businesses b on b.slug = v.slug
on conflict (address) do nothing;
