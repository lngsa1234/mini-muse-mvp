// Settings → Application profile: the answers Muse fills applications with.
// Saved on the server with the rest of the user's state (state.applicant); the
// apply flow reads it in server/agent/applicant.js.
import { $, esc } from "../../core/dom.js";
import { state } from "../../core/state.js";
import { defineFeature } from "../../core/registry.js";
import { save } from "../../core/storage.js";
import { audit } from "../../core/activity.js";
import { masterResume } from "../library/rank.js";
import { PROFILE_FIELDS, cleanProfile, contactFromResume } from "./profile.js";

let editing = false; // don't redraw over what the user is typing
let shown = "";

const input = (f, v) => f.yesNo
  ? `<select name="${f.key}"><option value="">Ask me</option>${["yes", "no"].map(o => `<option value="${o}"${v === o ? " selected" : ""}>${o === "yes" ? "Yes" : "No"}</option>`).join("")}</select>`
  : `<input name="${f.key}" value="${esc(v || "")}" placeholder="${esc(f.hint || "")}" autocomplete="off" maxlength="200">`;

function render() {
  const p = cleanProfile(state.applicant), n = Object.keys(p).length, now = JSON.stringify(p);
  $("profCount").textContent = `${n} of ${PROFILE_FIELDS.length}`;
  if (editing || (shown === now && $("profForm").children.length)) return;
  shown = now;
  $("profForm").innerHTML = PROFILE_FIELDS.map(f => `<label><span>${esc(f.label)}</span>${input(f, p[f.key])}</label>`).join("")
    + `<div class="prof-foot"><button class="btn primary" type="submit">Save</button><button class="btn" type="button" id="profFill">Fill contact details from my résumé</button><span class="sub" id="profNote" role="status"></span></div>`;
}

const values = () => Object.fromEntries(new FormData($("profForm")));

$("profForm").addEventListener("input", () => { editing = true; $("profNote").textContent = "Not saved yet"; });
$("profForm").addEventListener("submit", e => {
  e.preventDefault();
  state.applicant = cleanProfile(values());
  editing = false; shown = ""; render(); save();
  audit("application_profile", Object.keys(state.applicant), "Saved by you", "you");
  $("profNote").textContent = "Saved";
});
// Only blank boxes, and nothing is saved until the user presses Save.
$("profForm").addEventListener("click", e => {
  if (e.target.id !== "profFill") return;
  const cv = masterResume(state.docs), found = cv ? contactFromResume(cv.text) : {};
  let n = 0;
  for (const [k, v] of Object.entries(found)) { const box = $("profForm").elements[k]; if (box && !box.value) { box.value = v; n++; } }
  if (n) editing = true;
  $("profNote").textContent = !cv ? "Add your résumé to the Library first" : n ? `Filled ${n} from “${cv.title}”. Check them, then Save` : "Nothing new to fill from your résumé";
});

defineFeature({ id: "jobs", render });
