import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analyze, normalizeAddress } from "./analyze.ts";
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
