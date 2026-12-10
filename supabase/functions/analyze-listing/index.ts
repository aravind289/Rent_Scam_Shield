// POST { text: string } -> Analysis
// Reads reference data with the service role, scores the listing, stores an anonymous report.
import { createClient } from "npm:@supabase/supabase-js@2";
import { analyze, type Context } from "../_shared/analyze.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  let text = "";
  try {
    ({ text } = await req.json());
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

  const result = analyze(text, { medians: medians.data, known: known.data } as Context);

  // Store only anonymous fields: never the listing text or contact details.
  await db.from("reports").insert({
    neighborhood: result.extracted.neighborhood,
    score: result.score,
    verdict: result.verdict,
    signal_ids: result.signals.filter((s) => s.points > 0).map((s) => s.id),
  });

  return json(result);
});
