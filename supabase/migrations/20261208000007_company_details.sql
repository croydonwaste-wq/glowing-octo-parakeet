-- Owner corrections, 8 Dec 2026: the company is London Rubbish Clearance Ltd (company number 16430434), registered office
-- c/o SJT Accounting Solutions Ltd, Abbey House, 25 Clarendon Road, Redhill, RH1 1QZ. Croydon Waste, Guildford Rubbish Removal and London Rubbish Clearances are its trading names.
-- Croydon Waste's late cancellation fee is £50, not £49. The Croydon profile is generated from src/core/owner-supplied.ts (a test keeps them identical).

update public.businesses set profile = '{"tradingName": "Croydon Waste", "registeredName": "London Rubbish Clearance Ltd", "companyNumber": "16430434", "registeredOffice": "c/o SJT Accounting Solutions Ltd, Abbey House, 25 Clarendon Road, Redhill, RH1 1QZ", "vatStatus": "registered", "vatNumber": "531 5366 05", "vatRateBp": 2000, "phone": "0203 488 4529", "whatsapp": "07760 212996", "website": "www.croydonwaste.co.uk", "operatingHours": "24 hours a day, 7 days a week", "serviceArea": "Postcode areas SW, KT, TW, CR, SE, TN, E, W, N and NW", "servicesOffered": ["Rubbish removal", "House clearance", "Garden waste removal", "Office clearance", "Builders'' waste removal", "Christmas tree collection", "Other non-hazardous waste clearance within the scope of these services"], "servicesNotOffered": ["Asbestos", "Hazardous waste", "Sharps"], "paymentTerms": "Payment is due on receipt of invoice.", "cancellationPolicy": "Customers must give at least 24 hours'' notice to cancel a booking. Cancellations with less than 24 hours'' notice incur a cancellation fee of £50.", "accreditations": [], "licences": ["Environment Agency registered upper-tier waste carrier, broker and dealer, registration number CBDU677230"], "insurance": "Public liability cover is held. Only mention it if the customer asks about insurance.", "writingStyle": "Friendly, professional and concise.", "signature": "Kind regards,\nCroydon Waste\n0203 488 4529 | WhatsApp 07760 212996\nwww.croydonwaste.co.uk\n\nCroydon Waste is a trading name of London Rubbish Clearance Ltd. Registered in England and Wales, company number 16430434. Registered office: c/o SJT Accounting Solutions Ltd, Abbey House, 25 Clarendon Road, Redhill, RH1 1QZ. VAT number 531 5366 05."}'::jsonb, version = version + 1, updated_at = now() where slug = 'croydon-waste';

update public.businesses set profile = profile || jsonb_build_object(
  'registeredName', 'London Rubbish Clearance Ltd',
  'registeredOffice', 'c/o SJT Accounting Solutions Ltd, Abbey House, 25 Clarendon Road, Redhill, RH1 1QZ',
  'signature', 'Kind regards,
Guildford Rubbish Removal
01483 363 013
www.guildfordrubbishremoval.co.uk

Guildford Rubbish Removal is a trading name of London Rubbish Clearance Ltd. Registered in England and Wales, company number 16430434. Registered office: c/o SJT Accounting Solutions Ltd, Abbey House, 25 Clarendon Road, Redhill, RH1 1QZ. VAT number 531 5366 05.'
), version = version + 1, updated_at = now()
where slug = 'guildford-rubbish-removal';
