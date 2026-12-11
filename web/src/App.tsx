import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { SAMPLES } from "./samples";
import type { Analysis, ContactKind, Insufficient, ProfileAnswers, Report, Review, Source, Verdict } from "./types";

const VERDICT_LABEL: Record<Verdict, string> = {
  high_risk: "High risk",
  caution: "Caution",
  no_flags: "No red flags found",
};

// Short tags for the live feed (ids come from supabase/functions/_shared/analyze.ts)
const SIGNAL_TAG: Record<string, string> = {
  risky_payment: "Zelle / gift cards",
  out_of_town: "Landlord away",
  no_viewing: "No viewing",
  pressure: "Pressure",
  price_outlier: "Way under market",
  price_low: "Under market",
  address_conflict: "Cloned listing",
  known_match: "Matches known",
  no_address: "No address",
  free_email_agency: "Free email",
  license_missing: "No license",
  license_mismatch: "Someone else's license",
  license_unknown: "Bad license #",
  community_reported: "Reported before",
  fb_new_profile: "New profile",
  fb_bad_ratings: "Bad ratings",
  fb_no_ratings: "No ratings",
};

const JOINED_OPTIONS: [ProfileAnswers["joined"], string][] = [
  ["this_year", "This year"],
  ["older", "Before this year"],
  ["unknown", "Not sure"],
];
const RATING_OPTIONS: [ProfileAnswers["ratings"], string][] = [
  ["bad", "Bad or warnings"],
  ["none", "No ratings"],
  ["good", "Mostly good"],
  ["unknown", "Not sure"],
];

const MAX_SHOTS = 4;

interface Shot {
  id: string;
  url: string; // object URL for the thumbnail
  media_type: "image/jpeg";
  data: string; // base64
}

// Downscale to at most 1568px on the long edge and re-encode as JPEG: smaller uploads, cheaper reads, same legibility
async function toShot(file: File): Promise<Shot> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1568 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", 0.85),
  );
  const data = await new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.readAsDataURL(blob);
  });
  return { id: crypto.randomUUID(), url: URL.createObjectURL(blob), media_type: "image/jpeg", data };
}

const CONTACT_LABEL: Record<ContactKind, string> = { email: "Email", phone: "Phone", facebook: "Facebook" };

const MAX_POINTS = 40;

function timeAgo(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: [T, string][];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="question">
      <span>{label}</span>
      <div className="segmented" role="radiogroup" aria-label={label}>
        {options.map(([v, text]) => (
          <button key={v} role="radio" aria-checked={value === v} className={value === v ? "on" : ""} onClick={() => onChange(v)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

// Lets the renter flag the listing's contacts so the next person gets warned
function ReportContacts({ result }: { result: Analysis }) {
  const contacts: { kind: ContactKind; value: string }[] = [
    ...result.extracted.phones.map((value) => ({ kind: "phone" as const, value })),
    ...result.extracted.emails.map((value) => ({ kind: "email" as const, value })),
    ...result.extracted.facebook.map((value) => ({ kind: "facebook" as const, value })),
  ].slice(0, 5);
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [count, setCount] = useState(0);
  if (contacts.length === 0 || !supabase) return null;

  async function report() {
    setState("sending");
    const { data, error } = await supabase!.functions.invoke("report-contact", { body: { contacts } });
    if (error) return setState("error");
    setCount(Math.max(...(data.reported as { count: number }[]).map((r) => r.count)));
    setState("done");
  }

  const pretty = (c: { kind: ContactKind; value: string }) =>
    c.kind === "phone" ? c.value.replace(/(\d{3})(\d{3})(\d{4})/, "($1) $2-$3") : c.kind === "facebook" ? `fb.com/${c.value}` : c.value;

  return (
    <div className="report">
      <h3>Think it's a scam? Warn the next renter</h3>
      <ul className="contacts">
        {contacts.map((c) => (
          <li key={c.kind + c.value}>
            <span className="kind">{CONTACT_LABEL[c.kind]}</span>
            {pretty(c)}
          </li>
        ))}
      </ul>
      {state === "done" ? (
        <p className="reported">
          Reported. {count === 1 ? "You're the first to flag these." : `${count} people have now flagged these.`} Anyone who checks
          them will see a warning.
        </p>
      ) : (
        <button className="secondary" onClick={report} disabled={state === "sending"}>
          {state === "sending" ? "Reporting..." : "Report these contacts"}
        </button>
      )}
      {state === "error" && <p className="notice error">Couldn't save the report. Try again.</p>}
      <p className="fineprint">
        Only report if you believe it's a scam. We store a scrambled fingerprint of each contact, never the contact itself.
      </p>
    </div>
  );
}

// What we actually read: the pasted text and/or the pages behind any links
function Scanned({ sources, review }: { sources: Source[]; review: Review }) {
  return (
    <div className="scanned">
      <h3>What we scanned</h3>
      <ul className="sources">
        {sources.map((s, i) => (
          <li key={i} className={s.ok ? "ok" : "fail"}>
            <span className="src-icon" aria-hidden="true">{s.ok ? "✓" : "✕"}</span>
            <div>
              <div className="src-title">
                {s.kind === "text"
                  ? "Text you pasted"
                  : s.kind === "image"
                    ? s.title
                    : s.ok
                      ? s.title || s.domain
                      : `Couldn't open ${s.domain}`}
                {s.ok && s.chars ? (
                  <span className="src-meta">
                    {" "}
                    · {s.kind === "link" ? `${s.domain} · ` : ""}
                    {s.chars.toLocaleString()} characters {s.kind === "image" ? "transcribed" : "read"}
                  </span>
                ) : null}
              </div>
              {s.ok && s.excerpt && <p className="excerpt">“{s.excerpt}”</p>}
              {!s.ok && s.message && <p className="src-msg">{s.message}</p>}
            </div>
          </li>
        ))}
      </ul>
      {review.found.length > 0 && (
        <dl className="facts">
          {review.found.map((f) => (
            <div key={f.label}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {review.missing.length > 0 && (
        <details className="missing">
          <summary>{review.missing.length} check{review.missing.length > 1 ? "s" : ""} we couldn't run</summary>
          <ul>
            {review.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

// Quote with the words that triggered the flag marked
function Quote({ text, highlight }: { text: string; highlight?: string }) {
  const i = highlight ? text.toLowerCase().indexOf(highlight.toLowerCase()) : -1;
  if (i < 0) return <blockquote>“{text}”</blockquote>;
  return (
    <blockquote>
      “{text.slice(0, i)}
      <mark>{text.slice(i, i + highlight!.length)}</mark>
      {text.slice(i + highlight!.length)}”
    </blockquote>
  );
}

// supabase-js reports any non-2xx as a generic error; our functions put a readable message in the JSON body
async function errorMessage(error: unknown): Promise<string> {
  if (error instanceof FunctionsHttpError) {
    try {
      const body = await error.context.json();
      if (typeof body?.error === "string") return body.error;
    } catch {
      // not JSON; fall through
    }
    return `Something went wrong (HTTP ${error.context.status}). Try again in a moment.`;
  }
  return "Couldn't reach the checker. Check your connection and try again.";
}

function ShieldIcon({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2 4 5v6c0 5 3.4 9.3 8 11 4.6-1.7 8-6 8-11V5l-8-3z" fill="currentColor" />
      <path d="m8.5 12 2.5 2.5 4.5-5" fill="none" stroke="var(--hero)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Ring that fills to the score and counts up
function ScoreGauge({ score }: { score: number }) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return setShown(score);
    let raf = 0;
    const start = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / 900);
      setShown(Math.round(score * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score]);

  const r = 42;
  const c = 2 * Math.PI * r;
  return (
    <div className="gauge" role="img" aria-label={`Risk score ${score} out of 100`}>
      <svg viewBox="0 0 100 100">
        <circle cx="50" cy="50" r={r} className="track" />
        <circle cx="50" cy="50" r={r} className="fill" strokeDasharray={c} strokeDashoffset={c * (1 - shown / 100)} />
      </svg>
      <div className="gauge-num">
        <span>{shown}</span>
        <small>/ 100</small>
      </div>
    </div>
  );
}

export default function App() {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Analysis | null>(null);
  const [thin, setThin] = useState<Insufficient | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feed, setFeed] = useState<Report[]>([]);
  const [fbOpen, setFbOpen] = useState(false);
  const [shots, setShots] = useState<Shot[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [profile, setProfile] = useState<ProfileAnswers>({ joined: "unknown", ratings: "unknown" });
  const [, setNow] = useState(0);
  const resultRef = useRef<HTMLElement>(null);

  // Live feed of anonymous checks (Supabase Realtime)
  useEffect(() => {
    if (!supabase) return;
    supabase
      .from("reports")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(8)
      .then(({ data }) => data && setFeed(data as Report[]));

    const channel = supabase
      .channel("reports-feed")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "reports" }, (payload) =>
        setFeed((f) => [payload.new as Report, ...f].slice(0, 8)),
      )
      .subscribe();
    // Re-render so the "x minutes ago" labels stay fresh
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      supabase!.removeChannel(channel);
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (result || thin) resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [result, thin]);

  async function addFiles(files: File[]) {
    const imgs = files.filter((f) => f.type.startsWith("image/"));
    if (!imgs.length) return;
    const room = MAX_SHOTS - shots.length;
    if (room <= 0) return setError(`Up to ${MAX_SHOTS} screenshots per check.`);
    setError(null);
    try {
      const added = await Promise.all(imgs.slice(0, room).map(toShot));
      setShots((s) => [...s, ...added]);
      if (imgs.length > room) setError(`Only the first ${MAX_SHOTS} screenshots were added.`);
    } catch {
      setError("Couldn't read that image. Try a PNG or JPEG screenshot.");
    }
  }

  function removeShot(id: string) {
    setShots((s) => {
      const gone = s.find((x) => x.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return s.filter((x) => x.id !== id);
    });
  }

  function onPaste(e: ClipboardEvent) {
    const files = [...e.clipboardData.files];
    if (files.some((f) => f.type.startsWith("image/"))) {
      e.preventDefault();
      addFiles(files);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    addFiles([...e.dataTransfer.files]);
  }

  async function check() {
    if (!supabase) return;
    setLoading(true);
    setError(null);
    setResult(null);
    setThin(null);
    const images = shots.map(({ media_type, data }) => ({ media_type, data }));
    const body = { text, ...(images.length ? { images } : {}), ...(fbOpen ? { profile } : {}) };
    const { data, error } = await supabase.functions.invoke("analyze-listing", { body });
    setLoading(false);
    if (error) return setError(await errorMessage(error));
    if ((data as Insufficient).insufficient) return setThin(data as Insufficient);
    setResult(data as Analysis);
  }

  return (
    <>
      <header className="hero">
        <div className="wrap">
          <div className="brand">
            <ShieldIcon />
            <span>Rent Scam Shield</span>
          </div>
          <h1>
            Is that apartment <em>real</em>?
          </h1>
          <p className="sub">
            Paste a rental listing or the landlord's messages. Get a risk score and the evidence behind it before you send a
            dollar.
          </p>
          <dl className="stats">
            <div>
              <dt>~65,000</dt>
              <dd>rental scam reports to the FTC since 2020</dd>
            </div>
            <div>
              <dt>$65M</dt>
              <dd>lost by renters over the same period</dd>
            </div>
            <div>
              <dt>~1 in 2</dt>
              <dd>recent reports started with a Facebook ad</dd>
            </div>
          </dl>
        </div>
      </header>

      <main className="wrap">
        <section
          className={`checker ${dragging ? "dragging" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDragging(false);
          }}
          onDrop={onDrop}
        >
          {!supabase && (
            <p className="notice">
              Supabase isn't configured. Copy <code>web/.env.example</code> to <code>web/.env</code> and fill in your project
              URL and anon key.
            </p>
          )}

          <div className="samples">
            <span className="samples-label">Try one:</span>
            {SAMPLES.map((s) => (
              <button
                key={s.label}
                className="chip"
                onClick={() => {
                  setText(s.text);
                  shots.forEach((x) => URL.revokeObjectURL(x.url));
                  setShots([]);
                }}
              >
                <span className={`dot ${s.hint}`} />
                {s.label}
              </button>
            ))}
          </div>

          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={onPaste}
            placeholder="Paste a listing link, the listing text, or the landlord's messages... or paste a screenshot"
            rows={6}
          />

          <div className="shots">
            {shots.map((s, i) => (
              <figure key={s.id} className="shot">
                <img src={s.url} alt={`Screenshot ${i + 1}`} />
                <button className="shot-x" onClick={() => removeShot(s.id)} aria-label={`Remove screenshot ${i + 1}`}>
                  ×
                </button>
              </figure>
            ))}
            {shots.length < MAX_SHOTS && (
              <button className="add-shot" onClick={() => fileRef.current?.click()}>
                <span aria-hidden="true">＋</span>
                {shots.length ? "Add another" : "Upload screenshot"}
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
          </div>
          <p className="hint">
            Links work for Craigslist and most small sites. For <strong>Facebook, Zillow or StreetEasy</strong>, upload a
            screenshot of the listing (and the seller's messages). Screenshots are read once and not stored.
          </p>
          <div className={`fb ${fbOpen ? "open" : ""}`}>
            <button className="fb-toggle" onClick={() => setFbOpen((o) => !o)} aria-expanded={fbOpen}>
              <span className="fb-plus">{fbOpen ? "−" : "+"}</span> Found it on Facebook? Tell us about the poster's profile
            </button>
            {fbOpen && (
              <div className="fb-body">
                <Segmented
                  label="When did they join Facebook?"
                  options={JOINED_OPTIONS}
                  value={profile.joined}
                  onChange={(joined) => setProfile((p) => ({ ...p, joined }))}
                />
                <Segmented
                  label="Their Marketplace seller ratings"
                  options={RATING_OPTIONS}
                  value={profile.ratings}
                  onChange={(ratings) => setProfile((p) => ({ ...p, ratings }))}
                />
                <p className="fineprint">Open their profile: "Joined Facebook in…" and seller ratings are shown near the top.</p>
              </div>
            )}
          </div>

          <button className="primary" onClick={check} disabled={loading || !supabase || (text.trim().length < 10 && shots.length === 0)}>
            {loading ? (
              <span className="loading">
                <span className="spinner" aria-hidden="true" /> {shots.length
                  ? "Reading your screenshots..."
                  : /https?:\/\//.test(text)
                    ? "Opening the link and checking..."
                    : "Checking..."}
              </span>
            ) : (
              "Check this listing"
            )}
          </button>
          {error && <p className="notice error">{error}</p>}
        </section>

        {thin && (
          <section ref={resultRef} className="card thin">
            <div className="head">
              <div className="thin-icon" aria-hidden="true">?</div>
              <div>
                <div className="verdict">Not enough to score</div>
                <div className="meta">We won't guess. A score needs real listing details.</div>
              </div>
            </div>
            <p className="thin-msg">{thin.message}</p>
            <Scanned sources={thin.sources} review={thin.review} />
          </section>
        )}

        {result && (
          <section ref={resultRef} className={`card ${result.verdict}`}>
            <div className="head">
              <ScoreGauge score={result.score} />
              <div>
                <div className="verdict">{VERDICT_LABEL[result.verdict]}</div>
                <div className="meta">
                  {[result.extracted.address, result.extracted.price && `$${result.extracted.price}/mo`, result.extracted.neighborhood]
                    .filter(Boolean)
                    .join(" · ") || "Couldn't read address or price"}
                </div>
              </div>
            </div>
            <p className="summary">{result.review.summary}</p>
            <Scanned sources={result.sources} review={result.review} />
            {result.signals.length > 0 && <h3>Why this score</h3>}
            {result.signals.length > 0 && (
              <ul className="signals">
                {result.signals.map((s, i) => (
                  <li key={s.id} style={{ animationDelay: `${i * 70}ms` }}>
                    <div className="sig-top">
                      <strong>{s.label}</strong>
                      <span className={s.points < 0 ? "pts good" : "pts"}>{s.points > 0 ? `+${s.points}` : s.points}</span>
                    </div>
                    <div className={s.points < 0 ? "bar good" : "bar"}>
                      <span style={{ width: `${(Math.abs(s.points) / MAX_POINTS) * 100}%` }} />
                    </div>
                    {s.quote && <Quote text={s.quote} highlight={s.highlight} />}
                    <span className="detail">{s.detail}</span>
                  </li>
                ))}
              </ul>
            )}
            <h3>What to do next</h3>
            <ul className="steps">
              {result.next_steps.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
            {result.verdict !== "no_flags" && <ReportContacts key={result.score + text} result={result} />}
          </section>
        )}

        <section className="how">
          <h2>How it checks</h2>
          <ol>
            <li>
              <strong>Reads the listing</strong>
              <span>Pulls out the address, rent, bedrooms, emails and phone numbers.</span>
            </li>
            <li>
              <strong>Looks for the scam script</strong>
              <span>Zelle or gift-card deposits, an "away" landlord, no viewings, pressure to pay now.</span>
            </li>
            <li>
              <strong>Cross-checks the facts</strong>
              <span>Rent vs. the neighborhood median, and whether the address is already listed with someone else.</span>
            </li>
            <li>
              <strong>Checks the person</strong>
              <span>Looks up "agents" in New York's license records and checks if other renters reported the phone, email or profile.</span>
            </li>
          </ol>
        </section>

        {feed.length > 0 && (
          <section className="feed">
            <h2>
              <span className="live" /> Checked by New Yorkers
            </h2>
            <ul>
              {feed.map((r) => (
                <li key={r.id}>
                  <span className={`score-pill ${r.verdict}`}>{r.score}</span>
                  <div className="feed-body">
                    <div>
                      <strong>{r.neighborhood ?? "Unknown area"}</strong> · {VERDICT_LABEL[r.verdict]}
                    </div>
                    {r.signal_ids?.length > 0 && (
                      <div className="tags">
                        {r.signal_ids.map((id) => (
                          <span key={id} className="tag">
                            {SIGNAL_TAG[id] ?? id}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <time dateTime={r.created_at}>{timeAgo(r.created_at)}</time>
                </li>
              ))}
            </ul>
            <p className="privacy">Only the neighborhood, score and flags are shared. Never the listing text or contact details.</p>
          </section>
        )}

        <footer>
          A risk score is evidence, not proof. Never rely on it alone. Demo uses fictional data. Report scams at{" "}
          <a href="https://reportfraud.ftc.gov" target="_blank" rel="noreferrer">
            ReportFraud.ftc.gov
          </a>
          .
        </footer>
      </main>
    </>
  );
}
