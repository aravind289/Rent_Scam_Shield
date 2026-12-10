import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { SAMPLES } from "./samples";
import type { Analysis, Report, Verdict } from "./types";

const VERDICT_LABEL: Record<Verdict, string> = {
  high_risk: "High risk",
  caution: "Caution",
  no_flags: "No red flags found",
};

export default function App() {
  const [text, setText] = useState("");
  const [result, setResult] = useState<Analysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feed, setFeed] = useState<Report[]>([]);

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
    return () => {
      supabase!.removeChannel(channel);
    };
  }, []);

  async function check() {
    if (!supabase) return;
    setLoading(true);
    setError(null);
    setResult(null);
    const { data, error } = await supabase.functions.invoke("analyze-listing", { body: { text } });
    setLoading(false);
    if (error) return setError(error.message);
    setResult(data as Analysis);
  }

  return (
    <main>
      <h1>Rent Scam Shield</h1>
      <p className="sub">Paste a rental listing or the landlord's messages. See the evidence before you send a dollar.</p>

      {!supabase && (
        <p className="notice">
          Supabase isn't configured. Copy <code>web/.env.example</code> to <code>web/.env</code> and fill in your project URL and
          anon key.
        </p>
      )}

      <div className="samples">
        {SAMPLES.map((s) => (
          <button key={s.label} className="chip" onClick={() => setText(s.text)}>
            {s.label}
          </button>
        ))}
      </div>

      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Paste the listing text here..."
        rows={8}
      />
      <button className="primary" onClick={check} disabled={loading || !supabase || text.trim().length < 20}>
        {loading ? "Checking..." : "Check this listing"}
      </button>
      {error && <p className="notice error">{error}</p>}

      {result && (
        <section className={`card ${result.verdict}`}>
          <div className="head">
            <div className="score">{result.score}</div>
            <div>
              <div className="verdict">{VERDICT_LABEL[result.verdict]}</div>
              <div className="meta">
                {[result.extracted.address, result.extracted.price && `$${result.extracted.price}`, result.extracted.neighborhood]
                  .filter(Boolean)
                  .join(" · ") || "Couldn't read address or price"}
              </div>
            </div>
          </div>
          {result.signals.length > 0 && (
            <ul className="signals">
              {result.signals.map((s) => (
                <li key={s.id}>
                  <strong>
                    <span className={s.points < 0 ? "pts good" : "pts"}>{s.points > 0 ? `+${s.points}` : s.points}</span> {s.label}
                  </strong>
                  <span>{s.detail}</span>
                </li>
              ))}
            </ul>
          )}
          <h3>What to do next</h3>
          <ul>
            {result.next_steps.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </section>
      )}

      {feed.length > 0 && (
        <section className="feed">
          <h3>Checked by New Yorkers (live)</h3>
          <ul>
            {feed.map((r) => (
              <li key={r.id}>
                <span className={`dot ${r.verdict}`} />
                {r.neighborhood ?? "Unknown area"} · {VERDICT_LABEL[r.verdict]} ({r.score})
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer>
        A risk score is evidence, not proof. Never rely on it alone. Demo uses fictional data. Report scams at ReportFraud.ftc.gov.
      </footer>
    </main>
  );
}
