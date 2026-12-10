-- Community reports of scam contacts (phone, email, Facebook profile).
-- Stores only an HMAC of the contact and of the reporter's IP, never the raw values.
create table public.contact_reports (
  id            uuid primary key default gen_random_uuid(),
  contact_hash  text not null,
  kind          text not null check (kind in ('email', 'phone', 'facebook')),
  reporter_hash text not null,
  created_at    timestamptz not null default now(),
  -- one report per contact per reporter, so one person can't inflate the count
  unique (contact_hash, reporter_hash)
);
create index on public.contact_reports (contact_hash);

-- No anon policies: only the edge functions (service role) can read or write.
alter table public.contact_reports enable row level security;
