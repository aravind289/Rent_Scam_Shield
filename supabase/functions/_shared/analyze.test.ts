import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyze, extract, normalizeAddress, normalizeContact } from "./analyze.ts";
import { lookupLicense } from "./license.ts";
import { demoContext } from "./demo-data.ts";

const sample = (n: string) => readFileSync(new URL(`../../../samples/${n}`, import.meta.url), "utf8");

test("normalizes addresses", () => {
  assert.equal(normalizeAddress("123 Bedford Ave., Apt 4B"), "123 bedford avenue");
  assert.equal(normalizeAddress("31-10 30th Ave"), "31-10 30th avenue");
});

test("cloned listing with swapped contact is high risk", () => {
  const r = analyze(sample("fake-cloned-williamsburg.txt"), demoContext);
  assert.equal(r.verdict, "high_risk");
  const ids = r.signals.map((s) => s.id);
  for (const id of ["address_conflict", "risky_payment", "out_of_town", "price_outlier"]) assert.ok(ids.includes(id), id);
  assert.ok(r.score <= 100);
});

test("too-good-to-be-true Harlem listing is high risk", () => {
  const r = analyze(sample("fake-harlem-giftcard.txt"), demoContext);
  assert.equal(r.verdict, "high_risk");
});

test("legit listing with matching contact has no flags", () => {
  const r = analyze(sample("real-astoria.txt"), demoContext);
  assert.equal(r.verdict, "no_flags");
  assert.equal(r.score, 0);
  assert.ok(r.signals.some((s) => s.id === "known_match"));
});

test("ambiguous listing lands in caution", () => {
  const r = analyze(
    "Studio in East Village, $2,300 a month. Owner is traveling for work so message me by email: nyc.studio.rentals@gmail.com",
    demoContext,
  );
  assert.equal(r.verdict, "caution");
});

test("extracts agent name, license number and Facebook profile", () => {
  const ex = extract(sample("fake-facebook-agent.txt"), demoContext.medians);
  assert.equal(ex.agent_name, "Dorian Vexley");
  assert.equal(ex.claims_agent, true);
  assert.equal(ex.address, null);
  assert.deepEqual(ex.facebook, ["dorian.vexley.homes"]);
  assert.deepEqual(ex.phones, ["3475550199"]);

  const ex2 = extract("Agent: Karen A. Smith, NY License #30SM1065111. See facebook.com/profile.php?id=100087654321", []);
  assert.equal(ex2.agent_name, "Karen A. Smith");
  assert.equal(ex2.license_number, "30SM1065111");
  assert.deepEqual(ex2.facebook, ["100087654321"]);

  // Lowercase phrases, bullet lists and "This is ..." are not names
  assert.equal(extract("I'm currently out of the country, agent based in Brooklyn", []).agent_name, null);
  assert.equal(extract("Apartment features:\n- Large Bedrooms\n- High Ceilings\nThis is Great Value", []).agent_name, null);
});

test("unlicensed 'agent' on Facebook with no address is high risk", () => {
  const text = sample("fake-facebook-agent.txt");
  const without = analyze(text, demoContext);
  const r = analyze(text, { ...demoContext, license: { status: "name_not_found" } });
  assert.ok(r.signals.some((s) => s.id === "license_missing"));
  assert.ok(r.signals.some((s) => s.id === "no_address"));
  assert.equal(r.verdict, "high_risk");
  assert.ok(r.score > without.score);
});

test("license results change the score in the right direction", () => {
  const text = "Agent: Karen A. Smith, License #30SM1065111. 2BR in Astoria, $2,950/mo. Open house Sunday.";
  const ok = analyze(text, { ...demoContext, license: { status: "number_match", holder: "SMITH KAREN A", business: "DOUGLAS ELLIMAN" } });
  const other = analyze(text, { ...demoContext, license: { status: "number_other_name", holder: "JONES MARY" } });
  assert.ok(ok.signals.some((s) => s.id === "license_ok" && s.points < 0));
  assert.ok(other.signals.some((s) => s.id === "license_mismatch" && s.points > 0));
  assert.ok(other.score > ok.score);
});

test("community reports and Facebook profile answers add evidence", () => {
  const text = sample("fake-facebook-agent.txt");
  const once = analyze(text, { ...demoContext, reported: [{ kind: "phone", count: 1 }] });
  const many = analyze(text, { ...demoContext, reported: [{ kind: "phone", count: 3 }, { kind: "facebook", count: 0 }] });
  const r1 = once.signals.find((s) => s.id === "community_reported")!;
  const r3 = many.signals.find((s) => s.id === "community_reported")!;
  assert.ok(r3.points > r1.points);
  assert.match(r3.label, /3 people/);
  assert.match(r3.detail, /phone number/);

  const prof = analyze(text, { ...demoContext, profile: { joined: "this_year", ratings: "bad" } });
  const ids = prof.signals.map((s) => s.id);
  assert.ok(ids.includes("fb_new_profile") && ids.includes("fb_bad_ratings"));
});

test("normalizes contacts for hashing", () => {
  assert.equal(normalizeContact("phone", "+1 (347) 555-0199"), "3475550199");
  assert.equal(normalizeContact("email", " John@Gmail.com "), "john@gmail.com");
  assert.equal(normalizeContact("phone", "555"), null);
});

test("license lookup maps state API rows to a result", async () => {
  const fakeFetch = (rows: unknown[]) =>
    (async (url: string | URL | Request) => {
      calls.push(decodeURIComponent(String(url).replace(/\+/g, " ")));
      return new Response(JSON.stringify(rows));
    }) as typeof fetch;
  const calls: string[] = [];
  const base = extract("Agent: Karen A. Smith, License #30SM1065111", []);
  const row = { license_holder_name: "SMITH KAREN A", license_number: "30SM1065111", license_type: "ASSOCIATE BROKER", business_name: "DOUGLAS ELLIMAN" };

  assert.equal((await lookupLicense(base, fakeFetch([row])))?.status, "number_match");
  assert.equal((await lookupLicense(base, fakeFetch([{ ...row, license_holder_name: "JONES MARY" }])))?.status, "number_other_name");
  assert.equal((await lookupLicense(base, fakeFetch([])))?.status, "number_not_found");

  const byName = extract(sample("fake-facebook-agent.txt"), []);
  assert.equal((await lookupLicense(byName, fakeFetch([])))?.status, "name_not_found");
  assert.match(calls.at(-1)!, /'VEXLEY DORIAN'/);
  assert.equal((await lookupLicense(byName, fakeFetch([row, row])))?.status, "name_ambiguous");

  // No agent claim and no license number: nothing to look up
  assert.equal(await lookupLicense(extract("Nice studio, text me", []), fakeFetch([])), null);
  // State API down: skip the check rather than fail
  const down = (async () => new Response("err", { status: 503 })) as typeof fetch;
  assert.equal(await lookupLicense(base, down), null);
});

test("an agency email address alone isn't a claim to be an agent", () => {
  assert.equal(extract(sample("real-astoria.txt"), []).claims_agent, false);
  const r = analyze(sample("real-astoria.txt"), demoContext);
  assert.ok(!r.review.missing.some((m) => /Mentions an agent/.test(m)));
  assert.equal(extract("Licensed agent, call me", []).claims_agent, true);
});

test("screenshot watermarks and notes show up in the result", () => {
  const text = "1BR in Harlem, 456 Lenox Ave, $1,200/mo. Text 646-555-0188";
  const r = analyze(text, { ...demoContext, screenshots: { watermarks: ["StreetEasy"], notes: ["Photos show a doorman lobby"] } });
  const wm = r.signals.find((s) => s.id === "photo_watermark")!;
  assert.equal(wm.points, 15);
  assert.match(wm.detail, /StreetEasy watermark/);
  assert.ok(r.review.found.some((f) => f.label === "Seen in screenshot" && /doorman/.test(f.value)));
  assert.ok(!analyze(text, { ...demoContext, screenshots: { watermarks: [], notes: [] } }).signals.some((s) => s.id === "photo_watermark"));
});
