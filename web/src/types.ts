export type Verdict = "high_risk" | "caution" | "no_flags";

export interface Signal {
  id: string;
  label: string;
  points: number;
  detail: string;
}

export interface Analysis {
  extracted: { address: string | null; price: number | null; neighborhood: string | null };
  score: number;
  verdict: Verdict;
  signals: Signal[];
  next_steps: string[];
}

export interface Report {
  id: string;
  neighborhood: string | null;
  score: number;
  verdict: Verdict;
  signal_ids: string[];
  created_at: string;
}
