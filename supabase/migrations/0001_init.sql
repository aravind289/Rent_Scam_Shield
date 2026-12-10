-- Rent Scam Shield: initial schema

-- Reference data used by the scoring engine (read by the edge function with the service role)
create table public.neighborhood_medians (
  neighborhood text not null,
  bedrooms     int  not null,
  median_rent  int  not null,
  primary key (neighborhood, bedrooms)
);

create table public.known_listings (
  id            uuid primary key default gen_random_uuid(),
  address_norm  text not null,
  neighborhood  text,
  contact_email text,
  contact_phone text,
  source        text,
  created_at    timestamptz not null default now()
);
create index on public.known_listings (address_norm);

-- Anonymous, PII-free report of each check. Powers the live "checked tonight" feed.
create table public.reports (
  id           uuid primary key default gen_random_uuid(),
  neighborhood text,
  score        int  not null check (score between 0 and 100),
  verdict      text not null check (verdict in ('high_risk', 'caution', 'no_flags')),
  signal_ids   text[] not null default '{}',
  created_at   timestamptz not null default now()
);

alter table public.neighborhood_medians enable row level security;
alter table public.known_listings       enable row level security;
alter table public.reports              enable row level security;

-- Reference tables: no anon policies, so only the service role (edge function) can read them.
-- Reports: anyone can read the anonymous feed; only the service role can insert.
create policy "public can read reports" on public.reports
  for select to anon, authenticated using (true);

-- Realtime for the live feed
alter publication supabase_realtime add table public.reports;
