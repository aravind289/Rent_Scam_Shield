import test from "node:test";
import assert from "node:assert/strict";
import { fetchPage, findUrls, htmlToListing, isPrivateIp, isSafeUrl } from "./page.ts";
import { analyze, extract, hasEnoughInfo } from "./analyze.ts";
import { demoContext } from "./demo-data.ts";

// Shaped like a Craigslist posting (fictional content)
const LISTING_HTML = `<!doctype html><html><head>
<title>Sunny 2BR near the park - apts/housing for rent - craigslist</title>
<meta property="og:description" content="Sunny 2BR &amp;amp; renovated kitchen">
<script type="application/ld+json">{"@type":"Apartment","numberOfBedrooms":"2",
 "address":{"@type":"PostalAddress","streetAddress":"123 bedford ave","addressLocality":"Brooklyn"}}</script>
<script>var tracking = "zelle";</script></head>
<body><header>Log in</header><span class="price">$1,650</span>
<section id="postingbody">QR Code Link to This Post
I'm out of the country for work, so I can't show it.<br>Send the deposit by Zelle to hold it. Text 646-555-0101</section>
<footer>Venmo</footer></body></html>`;

const respond = (body: string, init: ResponseInit = {}) =>
  (async () => new Response(body, { headers: { "content-type": "text/html" }, ...init })) as typeof fetch;

test("finds up to two links and trims punctuation", () => {
  assert.deepEqual(findUrls("see https://a.com/x, and http://b.org/y. also https://c.net"), ["https://a.com/x", "http://b.org/y"]);
});

test("only public http(s) URLs are allowed", () => {
  for (const u of ["https://newyork.craigslist.org/x", "http://example.com/a?b=1"]) assert.ok(isSafeUrl(u), u);
  for (const u of [
    "file:///etc/passwd", "http://localhost:54321", "http://127.0.0.1", "http://169.254.169.254/latest", "http://[::1]/",
    "http://2130706433/", "http://user:pw@example.com", "http://example.com:8080", "http://db.internal/", "ftp://example.com",
  ]) assert.ok(!isSafeUrl(u), u);
  assert.ok(isPrivateIp("10.1.2.3") && isPrivateIp("172.20.0.1") && isPrivateIp("169.254.169.254") && isPrivateIp("::1"));
  assert.ok(!isPrivateIp("151.101.1.1") && !isPrivateIp("172.32.0.1"));
});

test("turns a listing page into text the engine understands", () => {
  const { title, text } = htmlToListing(LISTING_HTML);
  assert.match(title, /^Sunny 2BR/);
  assert.match(text, /Address: 123 Bedford Ave, Brooklyn/);
  assert.match(text, /Rent: \$1,650\/mo/);
  assert.doesNotMatch(text, /tracking|QR Code|Venmo/); // scripts, boilerplate and footer are dropped

  const r = analyze(text, demoContext);
  const ids = r.signals.map((s) => s.id);
  for (const id of ["out_of_town", "no_viewing", "risky_payment", "address_conflict"]) assert.ok(ids.includes(id), id);
  assert.equal(r.extracted.price, 1650);
  assert.equal(r.extracted.bedrooms, 2);
});

test("fetchPage reads a page, and reports blocks and login walls instead of scoring them", async () => {
  const ok = await fetchPage("https://example.com/listing", respond(LISTING_HTML), async () => ["93.184.216.34"]);
  assert.ok(ok.ok && ok.text!.includes("Zelle"));

  const blocked = await fetchPage("https://www.zillow.com/x", respond("denied", { status: 403 }), async () => ["1.2.3.4"]);
  assert.equal(blocked.reason, "blocked");
  assert.match(blocked.message!, /Zillow blocks automated access/);

  const fb = await fetchPage(
    "https://www.facebook.com/marketplace/item/1",
    respond("<title>Log into Facebook</title><body>Log in to continue</body>"),
    async () => ["1.2.3.4"],
  );
  assert.equal(fb.reason, "login");
  assert.match(fb.message!, /Facebook only shows listings to logged-in users/);

  const cf = await fetchPage("https://example.com/x", respond("<title>Just a moment...</title>"), async () => ["1.2.3.4"]);
  assert.equal(cf.reason, "blocked");
});

test("fetchPage refuses redirects and DNS answers that point at private addresses", async () => {
  const toMetadata = (async () =>
    new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } })) as typeof fetch;
  assert.equal((await fetchPage("https://short.link/abc", toMetadata, async () => ["1.2.3.4"])).reason, "unsafe");

  const rebind = await fetchPage("https://evil.example.com/", respond(LISTING_HTML), async () => ["10.0.0.5"]);
  assert.equal(rebind.reason, "unsafe");

  // If DNS lookups aren't allowed in the runtime, hostname rules still apply and public pages still load
  const noDns = await fetchPage("https://example.com/listing", respond(LISTING_HTML), async () => {
    throw new Error("not permitted");
  });
  assert.ok(noDns.ok);
});

test("a bare link or one-liner is not enough to score", () => {
  const thin = ["https://www.zillow.com/homedetails/123", "Is this legit? https://fb.com/marketplace/item/9"];
  for (const t of thin) assert.equal(hasEnoughInfo(t, extract(t, [])), false, t);
  const fine = "2BR in Astoria, $2,900/mo. Open house Saturday. Text (718) 555-0142";
  assert.ok(hasEnoughInfo(fine, extract(fine, [])));
});

test("results explain themselves: summary, quotes and what couldn't be checked", () => {
  const r = analyze(
    "Cozy studio, $1,100/mo. I'm traveling for work so I can't show it. Pay the deposit by Zelle today only!",
    demoContext,
  );
  assert.match(r.review.summary, /^\d red flags: /);
  const pay = r.signals.find((s) => s.id === "risky_payment")!;
  assert.match(pay.quote!, /Pay the deposit by Zelle today only!/);
  assert.match(pay.detail, /Mentions Zelle/);
  assert.ok(r.review.found.some((f) => f.label === "Rent" && f.value === "$1,100/mo"));
  assert.ok(r.review.missing.some((m) => /No street address/.test(m)));
  assert.ok(r.review.missing.some((m) => /community reports/.test(m)));
});
