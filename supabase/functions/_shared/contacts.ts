// Community reports are keyed by a keyed hash (HMAC) of the contact, never the contact itself.
// A plain hash of a phone number could be brute-forced; the secret pepper (CONTACT_PEPPER) prevents that
// if the table ever leaks.
import { type ContactKind, type Extracted, normalizeContact } from "./analyze.ts";

export interface Contact {
  kind: ContactKind;
  value: string;
}

export const contactsOf = (ex: Extracted): Contact[] => [
  ...ex.emails.map((value) => ({ kind: "email" as const, value })),
  ...ex.phones.map((value) => ({ kind: "phone" as const, value })),
  ...ex.facebook.map((value) => ({ kind: "facebook" as const, value })),
];

export async function hashContact(c: Contact, pepper: string): Promise<string | null> {
  const norm = normalizeContact(c.kind, c.value);
  if (!norm) return null;
  return hmac(`${c.kind}:${norm}`, pepper);
}

export async function hmac(message: string, pepper: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
