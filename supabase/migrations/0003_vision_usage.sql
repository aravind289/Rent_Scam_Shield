-- Per-visitor rate limit for screenshot checks (each one is a paid Claude call).
-- Stores only an HMAC of the visitor's IP, never the IP itself.
create table public.vision_usage (
  id         bigint generated always as identity primary key,
  ip_hash    text not null,
  images     int  not null,
  created_at timestamptz not null default now()
);
create index on public.vision_usage (ip_hash, created_at);

-- No anon policies: only the edge function (service role) can read or write.
alter table public.vision_usage enable row level security;
