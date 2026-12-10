// NY Department of State real estate license lookup, via the state's open data API (no key needed).
// Dataset: "Active Real Estate Salespersons and Brokers" (only active licenses are listed).
import type { Extracted, LicenseLookup } from "./analyze.ts";

const DATASET = "https://data.ny.gov/resource/yg7h-zjbf.json";

interface Row {
  license_holder_name: string;
  license_number: string;
  license_type: string;
  business_name?: string;
  license_expiration_date?: string;
}

// Socrata string literal: letters, spaces, apostrophes and hyphens only, quotes doubled
const lit = (s: string) => `'${s.toUpperCase().replace(/[^A-Z0-9' -]/g, "").replace(/'/g, "''")}'`;

async function query(where: string, fetchFn: typeof fetch): Promise<Row[]> {
  const url = `${DATASET}?${new URLSearchParams({ $where: where, $limit: "20" })}`;
  const res = await fetchFn(url, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`license lookup failed: ${res.status}`);
  return res.json();
}

const describe = (r: Row): Partial<LicenseLookup> => ({
  holder: r.license_holder_name,
  type: r.license_type,
  business: r.business_name,
  expires: r.license_expiration_date?.slice(0, 10),
});

// "Karen A. Smith" -> ["SMITH", "KAREN"]; the dataset stores names as "LAST FIRST [MIDDLE]"
function lastFirst(name: string): [string, string] {
  const parts = name.split(/\s+/).filter((p) => !/^[A-Z]\.?$/.test(p));
  return [parts[parts.length - 1], parts[0]];
}

// Returns null when there's nothing to look up or the state API is unavailable
export async function lookupLicense(ex: Extracted, fetchFn: typeof fetch = fetch): Promise<LicenseLookup | null> {
  try {
    if (ex.license_number) {
      const [row] = await query(`license_number=${lit(ex.license_number)}`, fetchFn);
      if (!row) return { status: "number_not_found" };
      const sameName = !ex.agent_name || row.license_holder_name.toUpperCase().includes(lastFirst(ex.agent_name)[0].toUpperCase());
      return { status: sameName ? "number_match" : "number_other_name", ...describe(row) };
    }
    if (ex.claims_agent && ex.agent_name) {
      const [last, first] = lastFirst(ex.agent_name);
      const name = `${last} ${first}`;
      // Exact "LAST FIRST", or followed by a middle name/initial ("%" added after sanitizing)
      const prefix = `${lit(name).slice(0, -1)} %'`;
      const rows = await query(`upper(license_holder_name)=${lit(name)} OR upper(license_holder_name) like ${prefix}`, fetchFn);
      if (rows.length === 0) return { status: "name_not_found" };
      if (rows.length === 1) return { status: "name_match", ...describe(rows[0]) };
      return { status: "name_ambiguous", matches: rows.length };
    }
    return null;
  } catch {
    return null;
  }
}
