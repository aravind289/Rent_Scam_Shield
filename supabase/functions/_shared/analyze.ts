// Rent Scam Shield: scoring engine.
// Pure TypeScript with no dependencies, so it runs in Deno (edge function), Node (tests/CLI) and anywhere else.
// It scores evidence. It cannot prove a listing is fake or real.

export type Verdict = "high_risk" | "caution" | "no_flags";

export interface Signal {
  id: string;
  label: string;
  points: number; // negative = reassuring
  detail: string;
}

export interface Extracted {
  address: string | null;
  address_norm: string | null;
  price: number | null;
  bedrooms: number | null;
  neighborhood: string | null;
  emails: string[];
  phones: string[];
}

export interface KnownListing {
  address_norm: string;
  contact_email: string | null;
  contact_phone: string | null;
}

export interface Median {
  neighborhood: string;
  bedrooms: number;
  median_rent: number;
}

export interface Context {
  medians: Median[];
  known: KnownListing[];
}

export interface Analysis {
  extracted: Extracted;
  score: number; // 0-100, higher = riskier
  verdict: Verdict;
  signals: Signal[];
  next_steps: string[];
}

const ABBR: Record<string, string> = {
  st: "street", ave: "avenue", av: "avenue", pl: "place", blvd: "boulevard",
  rd: "road", dr: "drive", ln: "lane", ct: "court",
};

export function normalizeAddress(a: string): string {
  return a
    .toLowerCase()
    .replace(/[.,#]/g, " ")
    .replace(/\b(apt|unit|suite|ste)\s*\w+\b/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => ABBR[w] ?? w)
    .join(" ");
}

const last10 = (s: string) => s.replace(/\D/g, "").slice(-10);

// ---------- extraction (regex heuristics; swap for an LLM call later) ----------

export function extract(text: string, medians: Median[]): Extracted {
  const priceMatch = text.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d{3,5})/);
  const price = priceMatch ? Number(priceMatch[1].replace(/,/g, "")) : null;

  let bedrooms: number | null = null;
  if (/\bstudio\b/i.test(text)) bedrooms = 0;
  const bm = text.match(/(\d)\s*-?\s*(?:br|bd|bed(?:room)?s?)\b/i);
  if (bm) bedrooms = Number(bm[1]);

  const addrMatch = text.match(
    /\b\d{1,5}(?:-\d{1,5})?\s+(?:[A-Za-z0-9.'-]+\s+){0,3}(?:street|st|avenue|ave|av|place|pl|boulevard|blvd|road|rd|drive|dr|lane|ln|court|ct)\b/i,
  );
  const address = addrMatch ? addrMatch[0].trim() : null;

  const lower = text.toLowerCase();
  const names = [...new Set(medians.map((m) => m.neighborhood))];
  const neighborhood = names.find((n) => lower.includes(n.toLowerCase())) ?? null;

  const emails = [...new Set((text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []).map((e) => e.toLowerCase()))];
  const phones = [
    ...new Set(
      (text.match(/(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? []).map(last10).filter((p) => p.length === 10),
    ),
  ];

  return {
    address,
    address_norm: address ? normalizeAddress(address) : null,
    price,
    bedrooms,
    neighborhood,
    emails,
    phones,
  };
}

// ---------- scoring ----------

const FREE_EMAIL = /@(gmail|yahoo|outlook|hotmail|aol|icloud|proton|protonmail)\./i;

export function analyze(text: string, ctx: Context): Analysis {
  const ex = extract(text, ctx.medians);
  const signals: Signal[] = [];
  const add = (id: string, label: string, points: number, detail: string) =>
    signals.push({ id, label, points, detail });

  if (/(zelle|wire transfer|wire the|western union|moneygram|gift ?card|crypto|bitcoin|cash ?app|venmo|apple pay)/i.test(text)) {
    add(
      "risky_payment", "Asks for hard-to-reverse payment", 25,
      "Zelle, wire, gift cards, crypto and similar methods are hard to recover. Legitimate landlords don't need them before a viewing.",
    );
  }
  if (/(out of (the )?(town|country|state|city)|overseas|abroad|missionary|deployed|traveling for work)/i.test(text)) {
    add("out_of_town", "Landlord is 'away'", 20, "A classic excuse for why no one can show the apartment.");
  }
  if (
    /(can'?t|cannot|unable|won'?t)[^.]{0,40}(show|viewing|tour|meet)/i.test(text) ||
    /(no (viewing|showing)s?|keys? (will be )?(mailed|shipped|sent))/i.test(text)
  ) {
    add("no_viewing", "No in-person viewing", 20, "Refusing to show the unit, or promising to mail keys, is a major red flag.");
  }
  if (/((hold|reserve|secure)[^.]{0,40}(deposit|fee|payment))|first come|act fast|many (applicants|people)|today only|before (someone|it'?s) (else|gone)/i.test(text)) {
    add("pressure", "Pressure to pay to 'hold' the unit", 10, "Urgency plus an upfront payment is the standard scam script.");
  }

  // price vs median
  if (ex.price && ex.neighborhood && ex.bedrooms !== null) {
    const m = ctx.medians.find(
      (x) => x.neighborhood.toLowerCase() === ex.neighborhood!.toLowerCase() && x.bedrooms === ex.bedrooms,
    );
    if (m) {
      const ratio = ex.price / m.median_rent;
      const pct = Math.round((1 - ratio) * 100);
      if (ratio < 0.6) add("price_outlier", "Rent far below market", 25, `$${ex.price} is ~${pct}% below the seeded median of $${m.median_rent}.`);
      else if (ratio < 0.75) add("price_low", "Rent well below market", 12, `$${ex.price} is ~${pct}% below the seeded median of $${m.median_rent}.`);
    }
  }

  // same address already listed by someone else
  if (ex.address_norm) {
    const hit = ctx.known.find((k) => k.address_norm === ex.address_norm);
    if (hit) {
      const emailMatch = !!hit.contact_email && ex.emails.includes(hit.contact_email.toLowerCase());
      const phoneMatch = !!hit.contact_phone && ex.phones.includes(last10(hit.contact_phone));
      const hasContact = ex.emails.length + ex.phones.length > 0;
      if (emailMatch || phoneMatch) {
        add("known_match", "Contact matches a known listing", -15, "This address is already listed with the same contact details.");
      } else if (hasContact) {
        add(
          "address_conflict", "Address already listed with a different contact", 40,
          "Scammers copy real listings and swap in their own contact info. Verify with the original lister.",
        );
      }
    }
  } else {
    add("no_address", "No exact street address", 8, "Listings without a precise address are harder to verify.");
  }

  if (ex.emails.some((e) => FREE_EMAIL.test(e)) && /(realty|realtor|real estate|properties|management|brokerage|agency|llc|leasing)/i.test(text)) {
    add("free_email_agency", "Agency claim with a free email address", 8, "Real brokerages usually use a company domain.");
  }

  const raw = signals.reduce((s, x) => s + x.points, 0);
  const score = Math.max(0, Math.min(100, raw));
  const verdict: Verdict = score >= 55 ? "high_risk" : score >= 25 ? "caution" : "no_flags";

  const next_steps =
    verdict === "high_risk"
      ? [
          "Do not send any money or personal documents.",
          "Search the address on StreetEasy/Zillow and compare the contact details.",
          "Report the listing to the platform and at ReportFraud.ftc.gov.",
        ]
      : verdict === "caution"
        ? [
            "Insist on an in-person or live-video viewing before paying anything.",
            "Verify the broker's license with the NY Department of State.",
            "Compare this listing's contact details with other listings for the address.",
          ]
        : [
            "No red flags found, which is not proof the listing is real.",
            "Still view the unit and sign a lease before paying a deposit.",
          ];

  return { extracted: ex, score, verdict, signals, next_steps };
}
