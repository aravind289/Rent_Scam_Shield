# Rent Scam Shield

Paste a rental listing (or a "landlord's" messages) and get a risk score with the evidence behind it. Built as a 90-minute prototype for Supabase Builder Day NYC.

> A score is evidence, not proof. The demo uses fictional data.

## Why
Rental scams are common: the FTC counts nearly 65,000 reports and about $65M in losses since 2020, and about half of recent reports started with a fake Facebook ad. Scammers usually copy a real listing and swap in their own contact info. This tool automates the manual check: does this address already exist with a different contact, is the price absurd, is the "landlord" asking for Zelle or gift cards?

## How it works
```
web (Vite + React)  ->  Edge Function analyze-listing  ->  scoring engine (pure TS)
        ^                        |                          reads: neighborhood_medians, known_listings
        |                        v
        +---- Realtime <---- reports (anonymous: neighborhood, score, verdict, signal ids)
```
- **Scoring engine** (`supabase/functions/_shared/analyze.ts`): regex extraction, then signals (risky payment, "landlord is away", no viewing, pressure, price vs. median, address already listed with a different contact, free email claiming to be an agency). The score is capped at 0 to 100.
- **Privacy:** the `reports` table stores only the neighborhood, score, verdict and signal ids. It never stores the listing text or contact details.
- **Supabase features used:** Edge Functions, Postgres + RLS, Realtime. Auth and Storage are next, for photo checks.

## Try the engine without Supabase
```bash
npm install
npm test
npm run analyze -- samples/fake-cloned-williamsburg.txt
```

## Run the full app
1. Create a Supabase project, then install the [Supabase CLI](https://supabase.com/docs/guides/cli).
2. Set up the database and function:
   ```bash
   supabase link --project-ref YOUR_REF
   supabase db push                              # runs migrations
   # paste supabase/seed.sql into the SQL editor (or: psql "$DB_URL" -f supabase/seed.sql)
   supabase functions deploy analyze-listing --no-verify-jwt
   ```
3. Run the web app:
   ```bash
   cd web && cp .env.example .env     # add your project URL + anon key
   npm install && npm run dev
   ```

## 3-minute demo
1. Hook: "Raise your hand if you've rented in NYC. Now keep it up if you've seen a listing that was too good to be true."
2. Click **Cloned listing**, then **Check**. It scores red, with reasons: same address already listed with a different contact, Zelle deposit, landlord abroad, rent 60%+ under median.
3. Click **Looks legit**. It comes back green.
4. Ask the audience to scan a QR code and paste listings. The live feed fills in via Realtime.

## Roadmap
- [ ] Photo reuse: perceptual-hash uploaded photos (Storage) and match against known listings
- [ ] NY Department of State broker license lookup
- [ ] LLM extraction for messy text and screenshots (keep the heuristics as a fallback)
- [ ] pgvector similarity against known scam scripts
- [ ] Real listing and rent data instead of the seeded demo rows
- [ ] Broker mode: alert when your listing is being cloned

## Prior art
Scamlord.ai, Ranpo AI, Showdigs Listing Shield and the platforms' own flag buttons exist. This project's angle is a multi-signal evidence report with a NYC focus and a live community feed.
