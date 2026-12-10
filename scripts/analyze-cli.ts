// Usage: npm run analyze -- samples/fake-cloned-williamsburg.txt
import { readFileSync } from "node:fs";
import { analyze, extract } from "../supabase/functions/_shared/analyze.ts";
import { demoContext } from "../supabase/functions/_shared/demo-data.ts";
import { lookupLicense } from "../supabase/functions/_shared/license.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run analyze -- <listing.txt>");
  process.exit(1);
}
const text = readFileSync(file, "utf8");
// Live NY license lookup; community reports need the database, so they're skipped here
const license = await lookupLicense(extract(text, demoContext.medians));
const r = analyze(text, { ...demoContext, license });
console.log(`\nScore: ${r.score}/100  Verdict: ${r.verdict}\n`);
for (const s of r.signals) console.log(` ${s.points >= 0 ? "+" : ""}${s.points}  ${s.label}\n      ${s.detail}`);
console.log("\nNext steps:");
for (const n of r.next_steps) console.log(` - ${n}`);
