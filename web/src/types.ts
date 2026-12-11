export type Verdict = "high_risk" | "caution" | "no_flags";

export interface Signal {
  id: string;
  label: string;
  points: number;
  detail: string;
  quote?: string;
  highlight?: string;
}

export interface Review {
  summary: string;
  found: { label: string; value: string }[];
  missing: string[];
}

export interface Source {
  kind: "text" | "link" | "image";
  ok: boolean;
  url?: string;
  domain?: string;
  title?: string;
  chars?: number;
  excerpt?: string;
  reason?: string;
  message?: string;
}

export interface Insufficient {
  insufficient: true;
  sources: Source[];
  review: Review;
  message: string;
}

export interface Analysis {
  extracted: {
    address: string | null;
    price: number | null;
    neighborhood: string | null;
    emails: string[];
    phones: string[];
    facebook: string[];
    agent_name: string | null;
    license_number: string | null;
  };
  score: number;
  verdict: Verdict;
  signals: Signal[];
  next_steps: string[];
  review: Review;
  sources: Source[];
}

export type ContactKind = "email" | "phone" | "facebook";

export interface ProfileAnswers {
  joined: "this_year" | "older" | "unknown";
  ratings: "bad" | "none" | "good" | "unknown";
}

export interface Report {
  id: string;
  neighborhood: string | null;
  score: number;
  verdict: Verdict;
  signal_ids: string[];
  created_at: string;
}
