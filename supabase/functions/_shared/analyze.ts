// Rent Scam Shield: scoring engine.
// Pure TypeScript with no dependencies, so it runs in Deno (edge function), Node (tests/CLI) and anywhere else.
// It scores evidence. It cannot prove a listing is fake or real.

export type Verdict = "high_risk" | "caution" | "no_flags";

export interface Signal {
  id: string;
  label: string;
  points: number; // negative = reassuring
  detail: string;
  quote?: string; // the sentence in the listing that triggered it
  highlight?: string; // the exact words inside the quote that matched
}

export interface Extracted {
  address: string | null;
  address_norm: string | null;
  price: number | null;
  bedrooms: number | null;
  neighborhood: string | null;
  emails: string[];
  phones: string[];
  facebook: string[]; // normalized profile ids, e.g. "daniel.homes" or "100087654321"
  agent_name: string | null;
  license_number: string | null;
  claims_agent: boolean;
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

// NY Department of State license lookup, done by the caller (the engine stays offline)
export interface LicenseLookup {
  status: "number_match" | "number_other_name" | "number_not_found" | "name_match" | "name_ambiguous" | "name_not_found";
  holder?: string;
  type?: string;
  business?: string;
  expires?: string;
  matches?: number;
}

// What the renter saw on the poster's Facebook profile
export interface ProfileAnswers {
  joined: "this_year" | "older" | "unknown";
  ratings: "bad" | "none" | "good" | "unknown";
}

export interface Context {
  medians: Median[];
  known: KnownListing[];
  license?: LicenseLookup | null;
  reported?: { kind: ContactKind; count: number }[]; // community reports per contact, PII never included
  profile?: ProfileAnswers | null;
  screenshots?: { watermarks: string[]; notes: string[] } | null; // visual facts read from uploaded screenshots
}

export type ContactKind = "email" | "phone" | "facebook";

// Plain-English recap of what was scanned, so the score isn't a black box
export interface Review {
  summary: string;
  found: { label: string; value: string }[];
  missing: string[]; // checks we couldn't run, and why
}

export interface Analysis {
  extracted: Extracted;
  score: number; // 0-100, higher = riskier
  verdict: Verdict;
  signals: Signal[];
  next_steps: string[];
  review: Review;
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

// Canonical form of a contact, used for hashing community reports
export function normalizeContact(kind: ContactKind, value: string): string | null {
  const v = value.trim().toLowerCase();
  if (kind === "email") return /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/.test(v) ? v : null;
  if (kind === "phone") return last10(v).length === 10 ? last10(v) : null;
  return /^[a-z0-9.]{5,50}$/.test(v) ? v : null;
}

const FB_RESERVED = new Set(["marketplace", "groups", "share", "profile.php", "events", "pages", "watch", "login"]);
const NAME = "([A-Z][a-z]+(?:\\s+[A-Z]\\.?)?\\s+[A-Z][a-zA-Z'-]+)";
// Explicit cues only: a looser "- First Last" signature pattern matched bullet lists like "- Large Bedrooms"
const NAME_PATTERNS = [
  new RegExp(`(?:[Mm]y name is|I am|I'm)\\s+${NAME}`),
  new RegExp(`(?:[Aa]gent|[Bb]roker|[Rr]ealtor|[Ss]alesperson)[:,]?\\s+${NAME}`),
];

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

  const facebook = [
    ...new Set(
      [...text.matchAll(/(?:facebook|fb)\.com\/(?:profile\.php\?id=(\d{5,})|([A-Za-z0-9.]{5,50}))/gi)]
        .map((m) => (m[1] ?? m[2]).toLowerCase().replace(/\.$/, ""))
        .filter((id) => !FB_RESERVED.has(id)),
    ),
  ];

  const agent_name = NAME_PATTERNS.map((re) => text.match(re)?.[1]).find(Boolean) ?? null;
  const licMatch = text.match(/\blic(?:ense|\.)?\s*(?:#|no\.?|number)?\s*:?\s*([0-9A-Z]{8,12})\b/i);
  const license_number = licMatch && /\d{6}/.test(licMatch[1]) ? licMatch[1].toUpperCase() : null;
  // Ignore emails and links: "leasing@example-realty.com" isn't someone claiming to be an agent
  const prose = text.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, " ").replace(/https?:\/\/\S+/g, " ");
  const claims_agent = /\b(licensed|real estate|realtor|broker|agent|realty|salesperson)\b/i.test(prose);

  return {
    address,
    address_norm: address ? normalizeAddress(address) : null,
    price,
    bedrooms,
    neighborhood,
    emails,
    phones,
    facebook,
    agent_name,
    license_number,
    claims_agent,
  };
}

// ---------- scoring ----------

const FREE_EMAIL = /@(gmail|yahoo|outlook|hotmail|aol|icloud|proton|protonmail)\./i;

export function analyze(text: string, ctx: Context): Analysis {
  const ex = extract(text, ctx.medians);
  const signals: Signal[] = [];
  const add = (id: string, label: string, points: number, detail: string, m?: RegExpMatchArray) =>
    signals.push({ id, label, points, detail, ...(m ? { quote: quoteAt(text, m.index!), highlight: m[0] } : {}) });

  const pay = text.match(/(zelle|wire transfer|wire the|western union|moneygram|gift ?cards?|crypto|bitcoin|cash ?app|venmo|apple pay)/i);
  if (pay) {
    add(
      "risky_payment", "Asks for hard-to-reverse payment", 25,
      `Mentions ${pay[1]}. Zelle, wire, gift cards, crypto and similar methods are hard to recover. Legitimate landlords don't need them before a viewing.`,
      pay,
    );
  }
  const away = text.match(/(out of (the )?(town|country|state|city)|overseas|abroad|missionary|deployed|traveling for work)/i);
  if (away) {
    add("out_of_town", "Landlord is 'away'", 20, "A classic excuse for why no one can show the apartment.", away);
  }
  const noView =
    text.match(/(can'?t|cannot|unable|won'?t)[^.]{0,40}(show|viewing|tour|meet)/i) ??
    text.match(/(no (viewing|showing)s?|keys? (will be )?(mailed|shipped|sent))/i);
  if (noView) {
    add("no_viewing", "No in-person viewing", 20, "Refusing to show the unit, or promising to mail keys, is a major red flag.", noView);
  }
  const rush = text.match(/((hold|reserve|secure)[^.]{0,40}(deposit|fee|payment))|first come|act fast|many (applicants|people)|today only|before (someone|it'?s) (else|gone)/i);
  if (rush) {
    add("pressure", "Pressure to pay to 'hold' the unit", 10, "Urgency plus an upfront payment is the standard scam script.", rush);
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

  // NY license check (only meaningful when the poster claims to be an agent or gives a license number)
  const lic = ctx.license;
  if (lic) {
    const who = [lic.holder, lic.type?.toLowerCase(), lic.business && `at ${lic.business}`].filter(Boolean).join(", ");
    const caveat = lic.business
      ? ` Scammers borrow real agents' names, so call ${lic.business} at a number you look up yourself.`
      : "";
    if (lic.status === "number_match") {
      add("license_ok", "License checks out", -10, `NY Department of State lists ${who}.${caveat}`);
    } else if (lic.status === "number_other_name") {
      add("license_mismatch", "License number belongs to someone else", 30, `That license is registered to ${who}, not the name in this listing.`);
    } else if (lic.status === "number_not_found") {
      add("license_unknown", "License number not found", 20, "No active New York license has this number.");
    } else if (lic.status === "name_match") {
      add("license_name_ok", "An agent with this name is licensed", -5, `NY Department of State lists ${who}. Ask for their license number to be sure it's the same person.${caveat}`);
    } else if (lic.status === "name_ambiguous") {
      add("license_name_common", "Several licensed agents share this name", 0, `${lic.matches} active licensees match. Ask for the license number and check it.`);
    } else if (lic.status === "name_not_found") {
      add("license_missing", "Claims to be an agent, but no NY license found", 20, `No active license is registered to ${ex.agent_name}. Agents must be licensed to rent out someone else's apartment.`);
    }
  }

  // Community reports of these contact details
  const reported = (ctx.reported ?? []).filter((r) => r.count > 0);
  if (reported.length) {
    const top = Math.max(...reported.map((r) => r.count));
    const what = [...new Set(reported.map((r) => (r.kind === "facebook" ? "Facebook profile" : r.kind === "phone" ? "phone number" : "email")))].join(" and ");
    add(
      "community_reported", `Reported as a scam by ${top} ${top === 1 ? "person" : "people"}`, top >= 2 ? 30 : 15,
      `This ${what} was reported by other Rent Scam Shield users. Reports are unverified, but take them seriously.`,
    );
  }

  // What the renter saw on the poster's Facebook profile
  const prof = ctx.profile;
  if (prof?.joined === "this_year") {
    add("fb_new_profile", "Brand-new Facebook profile", 12, "Scammers make fresh profiles after old ones get reported and blocked.");
  }
  if (prof?.ratings === "bad") {
    add("fb_bad_ratings", "Bad seller ratings or warnings", 20, "Other buyers have already flagged this profile.");
  } else if (prof?.ratings === "none") {
    add("fb_no_ratings", "No seller ratings", 5, "No track record on Marketplace. Not proof of anything, but nothing to vouch for them either.");
  } else if (prof?.ratings === "good") {
    add("fb_good_ratings", "Good seller ratings", -5, "A track record helps, but accounts can be bought or hijacked.");
  }

  // Another site's watermark on the photos: the classic sign of a copied listing
  const marks = (ctx.screenshots?.watermarks ?? []).filter(Boolean);
  if (marks.length) {
    add(
      "photo_watermark", "Photos carry another site's watermark", 15,
      `The photos show a ${listJoin(marks)} watermark. Scammers copy photos from real listings; find the original and contact that lister.`,
    );
  }

  const raw = signals.reduce((s, x) => s + x.points, 0);
  const score = Math.max(0, Math.min(100, raw));
  const verdict: Verdict = score >= 55 ? "high_risk" : score >= 25 ? "caution" : "no_flags";

  const next_steps =
    verdict === "high_risk"
      ? [
          "Do not send any money or personal documents.",
          ex.address
            ? "Search the address on StreetEasy/Zillow and compare the contact details."
            : "Search the phone number and the listing photos on Google to see where else they appear.",
          "Report the contact below, to the platform, and at ReportFraud.ftc.gov.",
        ]
      : verdict === "caution"
        ? [
            "Insist on an in-person or live-video viewing before paying anything.",
            ex.license_number || ex.agent_name
              ? "Call the agent's brokerage at a number you find yourself, not the one in the listing."
              : "Ask for the agent's full name and NY license number, then check it here.",
            "Compare this listing's contact details with other listings for the address.",
          ]
        : [
            "No red flags found, which is not proof the listing is real.",
            "Still view the unit and sign a lease before paying a deposit.",
          ];

  return { extracted: ex, score, verdict, signals, next_steps, review: review(ex, signals, ctx) };
}

// The sentence (or line) around a match, trimmed for display
export function quoteAt(text: string, index: number): string {
  const before = text.slice(0, index);
  const start = Math.max(before.search(/[^.!?\n]*$/), index - 120);
  const rest = text.slice(index);
  const endRel = rest.search(/[.!?\n]/);
  const end = endRel === -1 ? Math.min(text.length, index + 160) : Math.min(index + endRel + 1, index + 160);
  const q = text.slice(start, end).replace(/\s+/g, " ").trim();
  return (start > 0 && start === index - 120 ? "…" : "") + q + (end < text.length && !/[.!?]$/.test(q) ? "…" : "");
}

// Short phrases for the one-line summary
const PHRASE: Record<string, string> = {
  risky_payment: "asks for a hard-to-reverse payment",
  out_of_town: "the landlord says they're away",
  no_viewing: "you can't see the apartment in person",
  pressure: "pressures you to pay quickly",
  price_outlier: "the rent is far below market",
  price_low: "the rent is well below market",
  address_conflict: "the address is already listed by someone else",
  no_address: "there's no street address",
  free_email_agency: "an 'agency' uses a free email address",
  license_missing: "the 'agent' has no NY license",
  license_mismatch: "the license number belongs to someone else",
  license_unknown: "the license number doesn't exist",
  community_reported: "other renters reported these contacts",
  fb_new_profile: "the Facebook profile is brand new",
  fb_bad_ratings: "the poster has bad seller ratings",
  fb_no_ratings: "the poster has no seller ratings",
  photo_watermark: "the photos are watermarked by another site",
};

const listJoin = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function review(ex: Extracted, signals: Signal[], ctx: Context): Review {
  const found: Review["found"] = [];
  if (ex.address) found.push({ label: "Address", value: ex.address });
  if (ex.price) found.push({ label: "Rent", value: `$${ex.price.toLocaleString("en-US")}/mo` });
  if (ex.bedrooms !== null) found.push({ label: "Size", value: ex.bedrooms === 0 ? "Studio" : `${ex.bedrooms} bedroom` });
  if (ex.neighborhood) found.push({ label: "Area", value: ex.neighborhood });
  const contacts = [
    ex.phones.length && `${ex.phones.length} phone`,
    ex.emails.length && `${ex.emails.length} email`,
    ex.facebook.length && "Facebook profile",
  ].filter(Boolean) as string[];
  if (contacts.length) found.push({ label: "Contact", value: contacts.join(", ") });
  for (const note of (ctx.screenshots?.notes ?? []).slice(0, 3)) found.push({ label: "Seen in screenshot", value: note });
  if (ex.agent_name || ex.license_number) {
    found.push({ label: "Agent", value: [ex.agent_name, ex.license_number && `license #${ex.license_number}`].filter(Boolean).join(", ") });
  }

  const missing: string[] = [];
  if (!ex.address) missing.push("No street address, so we couldn't check whether the listing was copied from a real one.");
  if (!ex.price) missing.push("No rent amount, so we couldn't compare it with the neighborhood.");
  else if (!ex.neighborhood || ex.bedrooms === null || !ctx.medians.some((m) => m.neighborhood === ex.neighborhood && m.bedrooms === ex.bedrooms)) {
    missing.push("We don't have rent data for this area and size yet, so the price wasn't compared.");
  }
  if (contacts.length === 0) missing.push("No phone, email or Facebook link, so we couldn't check community reports.");
  if (ex.claims_agent && !ex.agent_name && !ex.license_number) {
    missing.push("Mentions an agent but gives no name or license number to look up.");
  }

  const bad = signals.filter((s) => s.points > 0).sort((a, b) => b.points - a.points);
  const good = signals.filter((s) => s.points < 0);
  let summary: string;
  if (bad.length === 0) {
    summary = good.length
      ? `No red flags, and some good signs: ${listJoin(good.map((s) => s.label.toLowerCase()))}.`
      : "We didn't find the usual scam patterns in this listing.";
  } else {
    const phrases = bad.slice(0, 3).map((s) => PHRASE[s.id] ?? s.label.toLowerCase());
    const more = bad.length > 3 ? `, plus ${bad.length - 3} more` : "";
    summary = `${bad.length} red flag${bad.length > 1 ? "s" : ""}: ${listJoin(phrases)}${more}.`;
    summary = summary[0].toUpperCase() + summary.slice(1);
  }
  return { summary, found, missing };
}

// True when there's enough listing content to score. A bare link or a one-liner isn't.
export function hasEnoughInfo(text: string, ex: Extracted): boolean {
  const prose = text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim();
  const facts = [ex.address, ex.price, ex.emails.length || ex.phones.length || ex.facebook.length || null].filter(Boolean).length;
  return prose.length >= 120 || (prose.length >= 40 && facts >= 1) || facts >= 2;
}
