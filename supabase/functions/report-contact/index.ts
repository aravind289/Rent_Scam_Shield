// POST { contacts: { kind: "email" | "phone" | "facebook", value: string }[] } -> { reported: { kind, count }[] }
// Records a community scam report for each contact. Stores only HMACs, never the contact or the reporter's IP.
import { createClient } from "npm:@supabase/supabase-js@2";
import { normalizeContact, type ContactKind } from "../_shared/analyze.ts";
import { hashContact, hmac } from "../_shared/contacts.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const KINDS: ContactKind[] = ["email", "phone", "facebook"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const pepper = Deno.env.get("CONTACT_PEPPER");
  if (!pepper) return json({ error: "Reporting isn't configured." }, 500);

  let contacts: { kind: ContactKind; value: string }[] = [];
  try {
    const body = await req.json();
    contacts = (Array.isArray(body.contacts) ? body.contacts : [])
      .filter((c: unknown): c is { kind: ContactKind; value: string } =>
        !!c && KINDS.includes((c as { kind: ContactKind }).kind) && typeof (c as { value: unknown }).value === "string")
      .filter((c: { kind: ContactKind; value: string }) => normalizeContact(c.kind, c.value));
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (contacts.length === 0 || contacts.length > 5) return json({ error: "Send 1 to 5 valid contacts." }, 400);

  // One report per contact per IP. The IP is hashed with the pepper and never stored raw.
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";
  const reporter_hash = await hmac(`reporter:${ip}`, pepper);
  const rows = await Promise.all(
    contacts.map(async (c) => ({ kind: c.kind, contact_hash: (await hashContact(c, pepper))!, reporter_hash })),
  );

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const ins = await db.from("contact_reports").upsert(rows, { onConflict: "contact_hash,reporter_hash", ignoreDuplicates: true });
  if (ins.error) return json({ error: "Could not save the report." }, 500);

  const { data } = await db.from("contact_reports").select("contact_hash").in("contact_hash", rows.map((r) => r.contact_hash));
  return json({
    reported: rows.map((r) => ({ kind: r.kind, count: (data ?? []).filter((d) => d.contact_hash === r.contact_hash).length })),
  });
});
