// POST { text: string, profile?: ProfileAnswers } -> Analysis
// Reads reference data with the service role, looks up the agent's license and community reports,
// scores the listing, and stores an anonymous report.
import { createClient } from "npm:@supabase/supabase-js@2";
import { analyze, extract, type Context, type ContactKind, type ProfileAnswers } from "../_shared/analyze.ts";
import { contactsOf, hashContact } from "../_shared/contacts.ts";
import { lookupLicense } from "../_shared/license.ts";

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
  let profile: ProfileAnswers | null = null;
  try {
    const body = await req.json();
    text = body.text;
    if (body.profile && JOINED.includes(body.profile.joined) && RATINGS.includes(body.profile.ratings)) {
      profile = { joined: body.profile.joined, ratings: body.profile.ratings };
    }
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (typeof text !== "string" || text.trim().length < 20 || text.length > 8000) {
    return json({ error: "Paste the listing text (20 to 8000 characters)." }, 400);
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const [medians, known] = await Promise.all([
    db.from("neighborhood_medians").select("neighborhood,bedrooms,median_rent"),
    db.from("known_listings").select("address_norm,contact_email,contact_phone"),
  ]);
  if (medians.error || known.error) return json({ error: "Could not load reference data." }, 500);

  const ex = extract(text, medians.data);
  const [license, reported] = await Promise.all([lookupLicense(ex), reportCounts(db, contactsOf(ex))]);

  const result = analyze(text, { medians: medians.data, known: known.data, license, reported, profile } as Context);

  // Store only anonymous fields: never the listing text or contact details.
  await db.from("reports").insert({
    neighborhood: result.extracted.neighborhood,
    score: result.score,
    verdict: result.verdict,
    signal_ids: result.signals.filter((s) => s.points > 0).map((s) => s.id),
  });

  return json(result);
});

// How many people reported each contact in this listing
async function reportCounts(
  db: ReturnType<typeof createClient>,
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
