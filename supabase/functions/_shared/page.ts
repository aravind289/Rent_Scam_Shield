// Fetches a listing page someone pasted a link to, and turns it into plain text the scoring engine can read.
// Only reads what the site serves publicly. Sites that need a login or block automated requests are reported
// as such, and the user is asked to paste the text instead. We never try to get around those blocks.

export interface PageResult {
  url: string;
  domain: string;
  ok: boolean;
  title?: string;
  text?: string; // listing text for the engine (structured facts first, then the description)
  chars?: number;
  reason?: "blocked" | "login" | "not_found" | "not_html" | "unsafe" | "error" | "empty";
  message?: string;
}

const MAX_BYTES = 2_000_000;
const MAX_TEXT = 6000;
const UA = "Mozilla/5.0 (compatible; RentScamShield/1.0; +https://rent-scam-shield.vercel.app)";

export function findUrls(text: string): string[] {
  const urls = (text.match(/https?:\/\/[^\s<>"')\]]+/gi) ?? []).map((u) => u.replace(/[.,;:!?]+$/, ""));
  return [...new Set(urls)].slice(0, 2);
}

// ---------- SSRF guard: public http(s) hosts only ----------

// Private, loopback, link-local (incl. cloud metadata 169.254.169.254), CGNAT, benchmark and multicast ranges
const PRIVATE_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) return true; // don't fetch IPv6 literals or v6 results at all; listing sites have v4
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  return PRIVATE_V4.some(([base, bits]) => {
    const mask = (~0 << (32 - bits)) >>> 0;
    return ((n & mask) >>> 0) === ((ipv4ToInt(base)! & mask) >>> 0);
  });
}

export function isSafeUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (u.username || u.password) return false;
  if (u.port && u.port !== "80" && u.port !== "443") return false;
  const host = u.hostname.toLowerCase();
  if (host.startsWith("[") || /^\d+$/.test(host) || /^[\d.]+$/.test(host)) return false; // IP literals, incl. decimal form
  if (host === "localhost" || !host.includes(".")) return false;
  if (/\.(local|localhost|internal|lan|home|corp|intranet)$/.test(host)) return false;
  return true;
}

type Resolver = (host: string) => Promise<string[]>;

// Deno's DNS lookup, when the runtime allows it; catches public names that point at private addresses
const denoResolver: Resolver | undefined =
  typeof (globalThis as { Deno?: { resolveDns?: unknown } }).Deno?.resolveDns === "function"
    ? (host) => (globalThis as unknown as { Deno: { resolveDns: (h: string, t: string) => Promise<string[]> } }).Deno.resolveDns(host, "A")
    : undefined;

// ---------- fetching ----------

export async function fetchPage(raw: string, fetchFn: typeof fetch = fetch, resolve: Resolver | undefined = denoResolver): Promise<PageResult> {
  let url = raw;
  const domain = () => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  };
  const fail = (reason: PageResult["reason"], message: string): PageResult => ({ url: raw, domain: domain(), ok: false, reason, message });

  try {
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      if (!isSafeUrl(url)) return fail("unsafe", "We only open public web pages.");
      if (resolve) {
        // If DNS lookup isn't permitted, fall back to the hostname rules above
        const ips = await resolve(new URL(url).hostname).catch(() => null);
        if (ips?.some(isPrivateIp)) return fail("unsafe", "We only open public web pages.");
      }
      res = await fetchFn(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
        headers: { "User-Agent": UA, Accept: "text/html,text/plain;q=0.9", "Accept-Language": "en-US,en;q=0.8" },
      });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        url = new URL(loc, url).toString();
        continue;
      }
      break;
    }
    if (!res || (res.status >= 300 && res.status < 400)) return fail("error", "The link redirected too many times.");

    const site = siteName(domain());
    if ([401, 403, 429, 451, 503, 999].includes(res.status)) {
      await res.body?.cancel();
      return fail("blocked", `${site} blocks automated access, so we couldn't read the listing. Copy the listing text and paste it here instead.`);
    }
    if (res.status === 404 || res.status === 410) {
      await res.body?.cancel();
      return fail("not_found", "That listing page doesn't exist anymore. It may have been taken down, which itself is common with scam posts.");
    }
    if (!res.ok) {
      await res.body?.cancel();
      return fail("error", `${site} returned an error (${res.status}). Try pasting the listing text instead.`);
    }
    const type = res.headers.get("content-type") ?? "";
    if (!/text\/html|text\/plain|application\/xhtml/i.test(type)) {
      await res.body?.cancel();
      return fail("not_html", "That link isn't a web page we can read. Paste the listing text instead.");
    }

    const html = await readCapped(res);
    const page = htmlToListing(html);
    if (looksLikeWall(page.title, page.body, domain())) {
      const why = /facebook\.com|fb\.com|instagram\.com/.test(domain())
        ? `${site} only shows listings to logged-in users, so we can't open it.`
        : `${site} showed a login or bot check instead of the listing.`;
      return fail(/log ?in|sign ?in/i.test(page.title) ? "login" : "blocked", `${why} Copy the listing text (or the seller's messages) and paste it here.`);
    }
    if (page.text.length < 40) return fail("empty", "We opened the page but couldn't find listing text on it. Paste the listing text instead.");

    return { url: raw, domain: domain(), ok: true, title: page.title, text: page.text, chars: page.text.length };
  } catch (e) {
    const timeout = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
    return fail("error", timeout ? "The site took too long to respond. Paste the listing text instead." : "We couldn't open that link. Paste the listing text instead.");
  }
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel();
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.length;
  }
  return new TextDecoder().decode(all.slice(0, MAX_BYTES));
}

const SITE_NAMES: Record<string, string> = {
  "facebook.com": "Facebook", "m.facebook.com": "Facebook", "fb.com": "Facebook", "instagram.com": "Instagram",
  "streeteasy.com": "StreetEasy", "zillow.com": "Zillow", "apartments.com": "Apartments.com", "renthop.com": "RentHop",
  "craigslist.org": "Craigslist", "trulia.com": "Trulia", "hotpads.com": "HotPads", "realtor.com": "Realtor.com",
};
const siteName = (domain: string) =>
  Object.entries(SITE_NAMES).find(([d]) => domain === d || domain.endsWith(`.${d}`))?.[1] ?? domain;

function looksLikeWall(title: string, body: string, domain: string): boolean {
  if (/^(log ?in|sign ?in|log into|just a moment|access (to this page has been )?denied|attention required|are you a robot|security check|captcha)/i.test(title)) return true;
  if (/facebook\.com|instagram\.com/.test(domain) && /log ?in|sign ?up/i.test(title + body.slice(0, 400))) return true;
  return /(verify you are (a )?human|enable javascript and cookies to continue|press (&|and) hold)/i.test(body.slice(0, 2000));
}

// ---------- HTML -> listing text ----------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
export const decodeEntities = (s: string) =>
  s
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/&amp;/g, "&"); // pages often double-encode (&amp;amp;)

const stripTags = (html: string) =>
  decodeEntities(
    html
      .replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\r]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();

function meta(html: string, key: string): string | undefined {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, "i");
  const tag = html.match(re)?.[0];
  const content = tag?.match(/content=["']([^"']*)["']/i)?.[1];
  return content ? decodeEntities(content).trim() : undefined;
}

interface Facts {
  address?: string;
  locality?: string;
  bedrooms?: number;
  price?: number;
}

// schema.org data (Apartment, Residence, Offer, PostalAddress...) that many listing sites embed
function jsonLdFacts(html: string): Facts {
  const facts: Facts = {};
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(visit);
    const o = node as Record<string, unknown>;
    const addr = o.address as Record<string, unknown> | undefined;
    if (addr && typeof addr === "object" && typeof addr.streetAddress === "string" && !facts.address) {
      facts.address = addr.streetAddress;
      if (typeof addr.addressLocality === "string") facts.locality = addr.addressLocality;
    }
    const beds = o.numberOfBedrooms ?? o.numberOfRooms;
    if (beds !== undefined && facts.bedrooms === undefined && Number.isFinite(Number(beds))) facts.bedrooms = Number(beds);
    const price = o.price ?? (o.offers as Record<string, unknown> | undefined)?.price;
    if (price !== undefined && facts.price === undefined && Number(price) > 100) facts.price = Number(price);
    Object.values(o).forEach((v) => typeof v === "object" && visit(v));
  };
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse(m[1]));
    } catch {
      // ignore malformed blocks
    }
  }
  return facts;
}

export function htmlToListing(html: string): { title: string; text: string; body: string } {
  const title = decodeEntities(meta(html, "og:title") ?? html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const description = meta(html, "og:description") ?? meta(html, "description") ?? "";
  const facts = jsonLdFacts(html);

  // Price: structured data, a price meta tag, or a visible price element
  if (!facts.price) {
    const p = meta(html, "product:price:amount") ?? meta(html, "og:price:amount") ?? html.match(/class=["'][^"']*\bprice\b[^"']*["'][^>]*>\s*\$?\s*([\d,]{3,7})/i)?.[1];
    if (p && Number(p.replace(/,/g, "")) > 100) facts.price = Number(p.replace(/,/g, ""));
  }

  const cleaned = html
    .replace(/<(script|style|noscript|svg|template|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|header|footer|aside|form)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  // Prefer the listing body when the site marks it (Craigslist uses #postingbody), else <article>/<main>, else <body>
  const main =
    cleaned.match(/<section[^>]+id=["']postingbody["'][^>]*>([\s\S]*?)<\/section>/i)?.[1] ??
    cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] ??
    cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1] ??
    cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] ??
    cleaned;
  const body = stripTags(main).replace(/^QR Code Link to This Post\s*/i, "");

  // Written in the same shapes the regex extractor understands
  const lines = [
    title,
    facts.address && `Address: ${titleCase(facts.address)}${facts.locality ? `, ${facts.locality}` : ""}`,
    facts.price && `Rent: $${facts.price.toLocaleString("en-US")}/mo`,
    facts.bedrooms !== undefined && (facts.bedrooms === 0 ? "Studio" : `${facts.bedrooms}BR`),
    body.length >= 40 ? body : description,
  ].filter(Boolean) as string[];
  const text = lines.join("\n").slice(0, MAX_TEXT);
  return { title, text, body };
}

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
