/*
 * The applicant profile: the answers almost every application asks for, kept
 * once (user_state.applicant) and edited in Settings → Application profile.
 * Pure: shared by the Settings page and the server (server/agent/applicant.js).
 *
 * The legal answers (authorized, sponsorship) are only ever what the user
 * chose or answered. Left blank, Muse asks; it never works them out.
 */
export const PROFILE_FIELDS = [
  { key: "full", label: "Full name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "city", label: "City and state", hint: "Detroit, MI" },
  { key: "postal", label: "Postal code" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "github", label: "GitHub" },
  { key: "website", label: "Website" },
  { key: "authorized", label: "Legally authorized to work in the US", yesNo: true },
  { key: "sponsorship", label: "Need visa sponsorship, now or later", yesNo: true },
  { key: "salary", label: "Desired salary", hint: "$200,000" },
  { key: "start", label: "Earliest start date", hint: "2 weeks after an offer" },
  { key: "notice", label: "Notice period" },
  { key: "relocate", label: "Willing to relocate", yesNo: true },
  { key: "onsite", label: "Willing to work on-site", yesNo: true }
];
const BY_KEY = new Map(PROFILE_FIELDS.map(f => [f.key, f]));

// Only known fields, trimmed; yes/no fields hold "yes", "no" or nothing.
export function cleanProfile(p) {
  const out = {};
  for (const [k, v] of Object.entries(p && typeof p === "object" ? p : {})) {
    const f = BY_KEY.get(k); if (!f) continue;
    const s = String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    if (!s || (f.yesNo && s !== "yes" && s !== "no")) continue;
    out[k] = s;
  }
  return out;
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const PHONE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const POSTAL = /\b\d{5}(?:-\d{4})?\b/;
const CITY = /\b([A-Z][a-zA-Z.]+(?:[ -][A-Z][a-zA-Z.]+){0,3}),\s*([A-Z]{2})\b/;
const LINKEDIN = /(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[\w%-]+\/?/i;
const GITHUB = /(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+\/?/i;

// Contact details from a résumé's text, to pre-fill the profile. Never the
// legal answers or preferences.
export function contactFromResume(text) {
  const lines = String(text || "").split("\n").map(l => l.replace(/^#+\s*/, "").trim()).filter(Boolean);
  const head = lines.slice(0, 6).join("\n"), city = head.match(CITY);
  const name = lines[0] || "";
  return cleanProfile({
    full: /^[\p{L}][\p{L} .'-]{1,40}$/u.test(name) && !/^[A-Z\s]{4,}$/.test(name) ? name : "",
    email: head.match(EMAIL)?.[0], phone: head.match(PHONE)?.[0],
    city: city ? `${city[1]}, ${city[2]}` : "", postal: head.match(POSTAL)?.[0],
    linkedin: String(text || "").match(LINKEDIN)?.[0], github: String(text || "").match(GITHUB)?.[0]
  });
}
