// Cleanup for creator-typed contact details before they go to Shopify, which
// rejects emoji/decorative symbols in address names and unknown provinces.

// Keep letters, marks, digits and the punctuation real names use; drop the
// sparkles/dingbats people decorate Instagram names with ("·˚✶· Jord ·✶˚。·").
export function cleanShopifyName(value: unknown): string {
  return String(value || "")
    .replace(/[^\p{L}\p{M}\p{N}\s'.\-]/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s'.\-]+|[\s'.\-]+$/g, "");
}

// First/last after cleaning; when the first part was all decoration, the
// last part becomes the first name rather than leaving it blank.
export function cleanShopifyNames(first: unknown, last: unknown): { first_name?: string; last_name?: string } {
  const f = cleanShopifyName(first);
  const l = cleanShopifyName(last);
  if (!f && l) return { first_name: l };
  return { first_name: f || undefined, last_name: l || undefined };
}

const AU_STATES: Record<string, string> = {
  NSW: "new south wales",
  VIC: "victoria",
  QLD: "queensland",
  SA: "south australia",
  WA: "western australia",
  TAS: "tasmania",
  ACT: "australian capital territory",
  NT: "northern territory",
};

function auStateFromPostcode(zip: string): string | undefined {
  const pc = Number(String(zip).replace(/\D/g, ""));
  if (!pc) return undefined;
  if ((pc >= 200 && pc <= 299) || (pc >= 2600 && pc <= 2619) || (pc >= 2900 && pc <= 2920)) return "ACT";
  if (pc >= 800 && pc <= 999) return "NT";
  if (pc >= 1000 && pc <= 2999) return "NSW";
  if ((pc >= 3000 && pc <= 3999) || (pc >= 8000 && pc <= 8999)) return "VIC";
  if ((pc >= 4000 && pc <= 4999) || (pc >= 9000 && pc <= 9999)) return "QLD";
  if (pc >= 5000 && pc <= 5999) return "SA";
  if (pc >= 6000 && pc <= 6999) return "WA";
  if (pc >= 7000 && pc <= 7999) return "TAS";
  return undefined;
}

const US_STATES: Record<string, string> = {
  AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california",
  CO: "colorado", CT: "connecticut", DE: "delaware", DC: "district of columbia",
  FL: "florida", GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois",
  IN: "indiana", IA: "iowa", KS: "kansas", KY: "kentucky", LA: "louisiana",
  ME: "maine", MD: "maryland", MA: "massachusetts", MI: "michigan",
  MN: "minnesota", MS: "mississippi", MO: "missouri", MT: "montana",
  NE: "nebraska", NV: "nevada", NH: "new hampshire", NJ: "new jersey",
  NM: "new mexico", NY: "new york", NC: "north carolina", ND: "north dakota",
  OH: "ohio", OK: "oklahoma", OR: "oregon", PA: "pennsylvania",
  RI: "rhode island", SC: "south carolina", SD: "south dakota",
  TN: "tennessee", TX: "texas", UT: "utah", VT: "vermont", VA: "virginia",
  WA: "washington", WV: "west virginia", WI: "wisconsin", WY: "wyoming",
  PR: "puerto rico", GU: "guam", VI: "virgin islands", AS: "american samoa",
  MP: "northern mariana islands", AA: "armed forces americas",
  AE: "armed forces europe", AP: "armed forces pacific",
};

// [first 3-digit ZIP prefix, last prefix, state], in ascending order.
const US_ZIP_RANGES: [number, number, string][] = [
  [5, 5, "NY"], [6, 7, "PR"], [8, 8, "VI"], [9, 9, "PR"], [10, 27, "MA"],
  [28, 29, "RI"], [30, 38, "NH"], [39, 49, "ME"], [50, 54, "VT"], [55, 55, "MA"],
  [56, 59, "VT"], [60, 69, "CT"], [70, 89, "NJ"], [90, 98, "AE"],
  [100, 149, "NY"], [150, 196, "PA"], [197, 199, "DE"], [200, 200, "DC"],
  [201, 201, "VA"], [202, 205, "DC"], [206, 219, "MD"], [220, 246, "VA"],
  [247, 268, "WV"], [270, 289, "NC"], [290, 299, "SC"], [300, 319, "GA"],
  [320, 339, "FL"], [340, 340, "AA"], [341, 349, "FL"], [350, 369, "AL"],
  [370, 385, "TN"], [386, 397, "MS"], [398, 399, "GA"], [400, 427, "KY"],
  [430, 459, "OH"], [460, 479, "IN"], [480, 499, "MI"], [500, 528, "IA"],
  [530, 549, "WI"], [550, 567, "MN"], [569, 569, "DC"], [570, 577, "SD"],
  [580, 588, "ND"], [590, 599, "MT"], [600, 629, "IL"], [630, 658, "MO"],
  [660, 679, "KS"], [680, 693, "NE"], [700, 714, "LA"], [716, 729, "AR"],
  [730, 732, "OK"], [733, 733, "TX"], [734, 749, "OK"], [750, 799, "TX"],
  [800, 816, "CO"], [820, 831, "WY"], [832, 838, "ID"], [840, 847, "UT"],
  [850, 865, "AZ"], [870, 884, "NM"], [885, 885, "TX"], [889, 898, "NV"],
  [900, 961, "CA"], [962, 966, "AP"], [967, 968, "HI"], [969, 969, "GU"],
  [970, 979, "OR"], [980, 994, "WA"], [995, 999, "AK"],
];

function usStateFromZip(zip: string): string | undefined {
  const digits = String(zip).replace(/\D/g, "");
  if (digits.length < 5) return undefined;
  const prefix = Number(digits.slice(0, 3));
  return US_ZIP_RANGES.find(([lo, hi]) => prefix >= lo && prefix <= hi)?.[2];
}

const CA_PROVINCES: Record<string, string> = {
  AB: "alberta", BC: "british columbia", MB: "manitoba", NB: "new brunswick",
  NL: "newfoundland and labrador", NS: "nova scotia", NT: "northwest territories",
  NU: "nunavut", ON: "ontario", PE: "prince edward island", QC: "quebec",
  SK: "saskatchewan", YT: "yukon",
};

// First letter of the postal code. X is shared by NT and NU, so it's left out.
const CA_POSTAL_LETTERS: Record<string, string> = {
  A: "NL", B: "NS", C: "PE", E: "NB", G: "QC", H: "QC", J: "QC", K: "ON",
  L: "ON", M: "ON", N: "ON", P: "ON", R: "MB", S: "SK", T: "AB", V: "BC", Y: "YT",
};

function caProvinceFromPostal(zip: string): string | undefined {
  return CA_POSTAL_LETTERS[String(zip).trim().charAt(0).toUpperCase()];
}

const REGIONS: Record<string, { names: Record<string, string>; fromZip: (zip: string) => string | undefined }> = {
  AU: { names: AU_STATES, fromZip: auStateFromPostcode },
  US: { names: US_STATES, fromZip: usStateFromZip },
  CA: { names: CA_PROVINCES, fromZip: caProvinceFromPostal },
};

// The gift page's region field is free text, so creators sometimes type their
// suburb or country there ("usa"). Shopify needs a real state/province, which
// the postcode gives us.
export function normalizeShopifyProvince(
  province: string | undefined,
  zip: string | undefined,
  countryCode: string | undefined
): string | undefined {
  const region = REGIONS[String(countryCode || "").toUpperCase()];
  if (!region) return province || undefined;
  const p = String(province || "").trim();
  const code = Object.keys(region.names).find(
    (k) => k === p.toUpperCase() || region.names[k] === p.toLowerCase()
  );
  if (code) return code;
  return region.fromZip(zip || "") || p || undefined;
}

const REGION_LABELS: Record<string, string> = { AU: "State", US: "State", CA: "Province" };

function titleCase(name: string): string {
  return name.replace(/\b(?!of\b|and\b)\p{L}/gu, (c) => c.toUpperCase());
}

// Dropdown choices for countries where Shopify validates the state/province;
// null means the country takes free text.
export function provinceOptions(
  countryCode: string | undefined
): { label: string; options: { code: string; name: string }[] } | null {
  const cc = String(countryCode || "").toUpperCase();
  const region = REGIONS[cc];
  if (!region) return null;
  return {
    label: REGION_LABELS[cc],
    options: Object.entries(region.names).map(([code, name]) => ({ code, name: titleCase(name) })),
  };
}

// The valid code for what's on file (or what the postcode implies), else "".
export function matchProvinceCode(
  province: string | undefined,
  zip: string | undefined,
  countryCode: string | undefined
): string {
  const region = REGIONS[String(countryCode || "").toUpperCase()];
  const code = region ? normalizeShopifyProvince(province, zip, countryCode) : undefined;
  return region && code && code in region.names ? code : "";
}
