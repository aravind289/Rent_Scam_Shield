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
- **Listing links** (`_shared/page.ts`): paste a link and the function opens the page, reads its schema.org data (address, bedrooms, price) and description, and scores that. Sites that require a login (Facebook) or block automated requests (StreetEasy, Zillow, Apartments.com, RentHop) are reported as such, and the user is asked to paste the text. We don't try to get around those blocks. Only public http(s) hosts are fetched: private, loopback and cloud-metadata addresses are refused, including via redirects and DNS.
- **Screenshots** (`_shared/vision.ts`): upload or paste up to 4 screenshots (Facebook, Zillow, StreetEasy, chats). The browser downsizes them, Claude (`claude-opus-5-5`, low effort, JSON-schema output) transcribes the listing text and notes the poster's join year, seller ratings and other sites' watermarks on the photos, and the same scoring engine scores the transcript. Claude only transcribes; it doesn't decide the score, so instructions hidden in a screenshot can't change the verdict. Images aren't stored. Rate-limited to 10 checks per visitor per hour (`vision_usage`, hashed IPs). Needs `supabase secrets set ANTHROPIC_API_KEY=...`.
- **No guessing:** a bare link we couldn't open, or a one-liner, returns "Not enough to score" instead of a number.
- **Explains itself:** every result has a one-line summary, a "What we scanned" panel (sources, facts found, checks we couldn't run), and each red flag quotes the sentence that triggered it with the matching words highlighted.
- **Checks the person, not just the listing** (useful for Facebook ads with no address):
  - **NY license lookup** (`_shared/license.ts`): if the poster claims to be an agent, their name or license number is checked against the NY Department of State's open data (`data.ny.gov`, dataset `yg7h-zjbf`, no key needed). No license, or a license belonging to someone else, is a red flag.
  - **Community reports** (`report-contact` function): renters can flag a listing's phone, email or Facebook profile. Later checks of the same contact show "reported by N people". One report per contact per IP.
  - **Facebook profile questions:** the renter says when the poster joined Facebook and what their seller ratings look like. Facebook has no API for this, so the renter reads it off the profile.
- **Privacy:** the `reports` table stores only the neighborhood, score, verdict and signal ids. Contact reports store only an HMAC of the contact and of the reporter's IP, keyed with a server secret (`CONTACT_PEPPER`), so the table can't be reversed into phone numbers. Neither table stores the listing text or raw contact details.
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
   supabase secrets set CONTACT_PEPPER=$(openssl rand -hex 32)
   supabase functions deploy analyze-listing report-contact --no-verify-jwt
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
- [ ] LLM extraction for messy text and screenshots (keep the heuristics as a fallback)
- [ ] pgvector similarity against known scam scripts
- [ ] Real listing and rent data instead of the seeded demo rows
- [ ] Broker mode: alert when your listing is being cloned

## Prior art
Scamlord.ai, Ranpo AI, Showdigs Listing Shield and the platforms' own flag buttons exist. This project's angle is a multi-signal evidence report with a NYC focus and a live community feed.
