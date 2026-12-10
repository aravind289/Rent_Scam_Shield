// Illustrative, FICTIONAL demo data. Keep in sync with supabase/seed.sql.
// Rents are rough placeholders for the prototype, not real market data.
import type { Context } from "./analyze.ts";

export const demoContext: Context = {
  medians: [
    { neighborhood: "Williamsburg", bedrooms: 1, median_rent: 3600 },
    { neighborhood: "Williamsburg", bedrooms: 2, median_rent: 4400 },
    { neighborhood: "Astoria", bedrooms: 1, median_rent: 2500 },
    { neighborhood: "Astoria", bedrooms: 2, median_rent: 3000 },
    { neighborhood: "Harlem", bedrooms: 1, median_rent: 2600 },
    { neighborhood: "Harlem", bedrooms: 2, median_rent: 3200 },
    { neighborhood: "Bushwick", bedrooms: 1, median_rent: 2900 },
    { neighborhood: "Bushwick", bedrooms: 2, median_rent: 3500 },
    { neighborhood: "East Village", bedrooms: 0, median_rent: 3200 },
    { neighborhood: "East Village", bedrooms: 1, median_rent: 4000 },
  ],
  known: [
    { address_norm: "123 bedford avenue", contact_email: "leasing@example-realty.com", contact_phone: "7185550101" },
    { address_norm: "31-10 30th avenue", contact_email: "leasing@example-realty.com", contact_phone: "7185550142" },
    { address_norm: "456 lenox avenue", contact_email: "rentals@example-properties.com", contact_phone: "2125550133" },
  ],
};
