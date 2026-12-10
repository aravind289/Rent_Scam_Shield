import type { Verdict } from "./types";

// Fictional demo listings (same as /samples at the repo root)
export const SAMPLES: { label: string; hint: Verdict; text: string }[] = [
  {
    label: "Cloned listing",
    hint: "high_risk",
    text: `Gorgeous sunny 2BR in Williamsburg, 123 Bedford Ave, $1,650/mo, utilities included!
I'm currently out of the country on missionary work so I can't show the apartment, but I will mail the keys as soon as you send the security deposit via Zelle to hold it. Many people are interested so act fast.
Contact: john.realty88@gmail.com`,
  },
  {
    label: "Too good to be true",
    hint: "high_risk",
    text: `Spacious 1 bed in Harlem, 456 Lenox Ave. Only $1,200 per month, pets OK!
No viewings right now. Pay the application fee with gift cards or Bitcoin to reserve it today only.
Text 646-555-0188 or email lenox.rentals@yahoo.com`,
  },
  {
    label: "Facebook ad, no address",
    hint: "high_risk",
    text: `Brand new 1BR near Prospect Park, $1,450/mo, heat and hot water included!! I'm Dorian Vexley, licensed real estate agent. Apartment is fully renovated, move in Jan 1st.
Showings are booked up this week, so send the $500 application fee by Cash App and I'll lock it in for you before someone else takes it.
Text 347-555-0199 or message me at facebook.com/dorian.vexley.homes`,
  },
  {
    label: "Looks legit",
    hint: "no_flags",
    text: `2BR apartment in Astoria, 31-10 30th Ave, $2,900/mo. Open house Saturday 11am-1pm, applications through our leasing office.
Contact: leasing@example-realty.com or (718) 555-0142`,
  },
];
