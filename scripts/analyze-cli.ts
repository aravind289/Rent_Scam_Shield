// Usage: npm run analyze -- samples/fake-cloned-williamsburg.txt
import { readFileSync } from "node:fs";
import { analyze } from "../supabase/functions/_shared/analyze.ts";
import { demoContext } from "../supabase/functions/_shared/demo-data.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: npm run analyze -- <listing.txt>");
  process.exit(1);
}
const r = analyze(readFileSync(file, "utf8"), demoContext);
console.log(`\nScore: ${r.score}/100  Verdict: ${r.verdict}\n`);
for (const s of r.signals) console.log(` ${s.points >= 0 ? "+" : ""}${s.points}  ${s.label}\n      ${s.detail}`);
console.log("\nNext steps:");
for (const n of r.next_steps) console.log(` - ${n}`);
