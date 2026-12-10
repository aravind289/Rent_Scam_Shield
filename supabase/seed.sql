-- FICTIONAL demo data. Keep in sync with supabase/functions/_shared/demo-data.ts.
-- Rents are rough placeholders for the prototype, not real market data.
insert into public.neighborhood_medians (neighborhood, bedrooms, median_rent) values
  ('Williamsburg', 1, 3600), ('Williamsburg', 2, 4400),
  ('Astoria',      1, 2500), ('Astoria',      2, 3000),
  ('Harlem',       1, 2600), ('Harlem',       2, 3200),
  ('Bushwick',     1, 2900), ('Bushwick',     2, 3500),
  ('East Village', 0, 3200), ('East Village', 1, 4000)
on conflict do nothing;

insert into public.known_listings (address_norm, neighborhood, contact_email, contact_phone, source) values
  ('123 bedford avenue', 'Williamsburg', 'leasing@example-realty.com',    '7185550101', 'demo'),
  ('31-10 30th avenue',  'Astoria',      'leasing@example-realty.com',    '7185550142', 'demo'),
  ('456 lenox avenue',   'Harlem',       'rentals@example-properties.com','2125550133', 'demo');

-- Starter rows so the live feed isn't empty on stage
insert into public.reports (neighborhood, score, verdict, signal_ids) values
  ('Bushwick', 78, 'high_risk', '{risky_payment,price_outlier,no_viewing}'),
  ('Astoria',   0, 'no_flags',  '{}'),
  ('Harlem',   45, 'caution',   '{out_of_town,pressure}');
