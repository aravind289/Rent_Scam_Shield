// POST { text?: string, images?: ScreenshotInput[], profile?: ProfileAnswers }
//   -> Analysis & { sources } | { insufficient: true, sources, review, message }
// Reads uploaded screenshots with Claude, opens any listing links in the text, reads reference data with the service role, looks up the agent's license
// and community reports, scores the listing, and stores an anonymous report.
// If there isn't enough to go on (e.g. a link we couldn't open), it says so instead of scoring.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { analyze, extract, hasEnoughInfo, review, type Context, type ContactKind, type ProfileAnswers } from "../_shared/analyze.ts";
import { contactsOf, hashContact, hmac } from "../_shared/contacts.ts";
import { lookupLicense } from "../_shared/license.ts";
import { fetchPage, findUrls } from "../_shared/page.ts";
import {
  MAX_IMAGE_B64, MAX_IMAGES, MEDIA_TYPES, readScreenshots, type ScreenshotInput, VisionError, type VisionResult,
} from "../_shared/vision.ts";

const SCREENSHOTS_PER_HOUR = 10;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const JOINED = ["this_year", "older", "unknown"];
const RATINGS = ["bad", "none", "good", "unknown"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  let text = "";
  let images: ScreenshotInput[] = [];
  let profile: ProfileAnswers | null = null;
  try {
    const body = await req.json();
    text = typeof body.text === "string" ? body.text : "";
    if (Array.isArray(body.images)) images = body.images;
    if (body.profile && JOINED.includes(body.profile.joined) && RATINGS.includes(body.profile.ratings)) {
      profile = { joined: body.profile.joined, ratings: body.profile.ratings };
    }
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (images.length > MAX_IMAGES) return json({ error: `Upload up to ${MAX_IMAGES} screenshots at a time.` }, 400);
  if (images.some((i) => !i || !MEDIA_TYPES.includes(i.media_type) || typeof i.data !== "string" || !i.data || i.data.length > MAX_IMAGE_B64)) {
    return json({ error: "Screenshots must be JPEG, PNG, WebP or GIF images under 3 MB." }, 400);
  }
  if ((images.length === 0 && text.trim().length < 10) || text.length > 8000) {
    return json({ error: "Paste a listing link, the listing text, or upload a screenshot." }, 400);
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // Screenshots: rate-limit per visitor (each one is a paid Claude call), then transcribe
  let vision: VisionResult | null = null;
  if (images.length) {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    const pepper = Deno.env.get("CONTACT_PEPPER");
    if (!apiKey || !pepper) return json({ error: "Screenshot checks aren't set up yet. Paste the listing text instead." }, 503);
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const ip_hash = await hmac(`vision:${ip}`, pepper);
    const since = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await db.from("vision_usage").select("id", { count: "exact", head: true }).eq("ip_hash", ip_hash).gte("created_at", since);
    if ((count ?? 0) >= SCREENSHOTS_PER_HOUR) {
      return json({ error: `You've run ${SCREENSHOTS_PER_HOUR} screenshot checks in the last hour. Try again later, or paste the listing text.` }, 429);
    }
    await db.from("vision_usage").insert({ ip_hash, images: images.length });
    try {
      vision = await readScreenshots(images, apiKey);
    } catch (e) {
      console.error("vision failed", e instanceof Error ? e.message : e);
      return json({ error: e instanceof VisionError ? e.message : "We couldn't read the screenshots. Try again, or paste the listing text." }, 502);
    }
  }

  // Open pasted links and score what's on the page together with anything else that was pasted
  const pages = await Promise.all(findUrls(text).map((u) => fetchPage(u)));
  const pasted = text.replace(/https?:\/\/\S+/g, " ").trim();
  // Keep the links in: a facebook.com/<profile> link is a contact we check against community reports
  const combined = [text.trim(), vision?.transcript ?? "", ...pages.filter((p) => p.ok).map((p) => p.text!)]
    .filter(Boolean)
    .join("\n\n");
  const sources = [
    ...(vision
      ? [{
        kind: "image", ok: vision.transcript.trim().length > 0, chars: vision.transcript.length,
        title: `${images.length} screenshot${images.length > 1 ? "s" : ""}${vision.platform ? ` from ${vision.platform}` : ""}`,
        excerpt: vision.transcript ? excerpt(vision.transcript.replace(/\[Screenshot \d+\]\s*/g, "")) : undefined,
        message: vision.transcript ? undefined : "We couldn't find any listing text in the screenshots.",
      }]
      : []),
    ...(pasted.length >= 10 ? [{ kind: "text", ok: true, chars: pasted.length, excerpt: excerpt(pasted) }] : []),
    ...pages.map((p) => ({
      kind: "link", ok: p.ok, url: p.url, domain: p.domain, title: p.title, chars: p.chars,
      excerpt: p.text ? excerpt(p.text) : undefined, reason: p.reason, message: p.message,
    })),
  ];

  const [medians, known] = await Promise.all([
    db.from("neighborhood_medians").select("neighborhood,bedrooms,median_rent"),
    db.from("known_listings").select("address_norm,contact_email,contact_phone"),
  ]);
  if (medians.error || known.error) return json({ error: "Could not load reference data." }, 500);

  const ex = extract(combined, medians.data);
  if (vision?.page_type === "not_rental" || !hasEnoughInfo(combined, ex)) {
    const failed = pages.find((p) => !p.ok);
    const notRental = vision?.page_type === "not_rental" &&
      "These screenshots don't look like a rental listing or messages about one.";
    return json({
      insufficient: true,
      sources,
      review: review(ex, [], { medians: medians.data, known: [] } as Context),
      message: notRental || failed?.message ||
        "There isn't enough here to judge. Paste the full listing text, including the price, address and how they want to be paid.",
    });
  }
  // The renter's own answers win; otherwise use what the screenshot shows on the poster's profile
  if (!profile && vision && (vision.profile_joined_year || vision.seller_ratings !== "unknown")) {
    const year = new Date().getFullYear();
    profile = {
      joined: !vision.profile_joined_year ? "unknown" : vision.profile_joined_year >= year ? "this_year" : "older",
      ratings: vision.seller_ratings,
    };
  }

  const [license, reported] = await Promise.all([lookupLicense(ex), reportCounts(db, contactsOf(ex))]);

  const result = analyze(combined, {
    medians: medians.data, known: known.data, license, reported, profile,
    screenshots: vision ? { watermarks: vision.watermarks, notes: vision.notes } : null,
  } as Context);

  // Store only anonymous fields: never the listing text or contact details.
  await db.from("reports").insert({
    neighborhood: result.extracted.neighborhood,
    score: result.score,
    verdict: result.verdict,
    signal_ids: result.signals.filter((s) => s.points > 0).map((s) => s.id),
  });

  return json({ ...result, sources });
});

const excerpt = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 280 ? `${t.slice(0, 277)}…` : t;
};

// How many people reported each contact in this listing
async function reportCounts(
  db: SupabaseClient,
  contacts: { kind: ContactKind; value: string }[],
): Promise<{ kind: ContactKind; count: number }[]> {
  const pepper = Deno.env.get("CONTACT_PEPPER");
  if (!pepper || contacts.length === 0) return [];
  const hashed = (await Promise.all(contacts.map(async (c) => ({ kind: c.kind, hash: await hashContact(c, pepper) }))))
    .filter((c): c is { kind: ContactKind; hash: string } => !!c.hash);
  const { data, error } = await db.from("contact_reports").select("contact_hash").in("contact_hash", hashed.map((c) => c.hash));
  if (error || !data) return [];
  return hashed.map((c) => ({ kind: c.kind, count: data.filter((r) => r.contact_hash === c.hash).length }));
}
