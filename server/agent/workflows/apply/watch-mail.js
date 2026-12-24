/*
 * Applications whose confirmation hasn't been seen: look in Gmail, record it,
 * and leave a note in the chat. No model. The open Mini Muse tab asks for this
 * a few minutes after a submit and when the user comes back
 * (public/js/workflow/confirmations.js); companies often write within minutes
 * (Samsara, Dec 23: one minute).
 *
 *  - Muse sent it: the company's email since then confirms it.
 *  - The user sent it themselves: an email naming the company AND the role
 *    marks that tracked job applied. Only the company: Muse asks.
 */
import { withLog, repoWithLog } from "../../../platform/data/job-log.js";
import { confirmationQuery, findConfirmation, sentBefore, SENT_QUERY } from "./confirm.js";

const DAY = 86_400_000, SEEN_CAP = 100, BUSY_MS = 330_000;
const lower = v => String(v || "").toLowerCase();

// deps: { store, repo, google(action, body), now? } -> { notes, changed, jobs?, busy?, problem? }
export async function checkConfirmations(userId, { store, repo, google, now = () => Date.now() }) {
  // Never while a turn runs: it saves the same tracker.
  const chat = await store.listChat(userId);
  if (chat.some(m => m.role === "assistant" && m.live && now() - (m.updatedAt || m.t) < BUSY_MS)) return { notes: [], changed: false, busy: true };
  const data = await store.getState(userId);
  const log = repoWithLog(repo, data, async jobs => { data.jobs = jobs; await store.patchState(userId, { jobs }); });
  const apps = withLog(await repo.listGoals(), data.jobs).flatMap(g => (g.applications || []).map(a => ({ ...a, goal_id: g.id })));
  const waiting = apps.filter(a => a.confirmation === "pending" && a.submitted_at && now() - Date.parse(a.submitted_at) < 21 * DAY);
  const open = apps.filter(a => ["saved", "drafted"].includes(a.status) && a.confirmation !== "pending");
  if (!waiting.length && !open.length) return { notes: [], changed: false };

  const seen = new Set(data.mailSeen || []), notes = [];
  let changed = false;
  const save = async (a, mail) => {
    await log.updateGoal(a.goal_id, { application: { company: a.company, role: a.role, status: "applied", confirmation: `email: ${mail.subject}` } });
    seen.add(mail.id); changed = true;
  };
  // The email's own id names the note, so two open tabs leave one.
  const say = async (id, text) => {
    const m = { id: `note_${id}`, role: "assistant", note: true, text, acts: [], live: false, t: now() + notes.length };
    await store.saveMessage(userId, m); notes.push(m);
  };
  const search = async body => (await google("mail/search", body))?.messages || [];
  try {
    for (const a of waiting.slice(0, 5)) {
      const mail = findConfirmation(await search({ query: confirmationQuery(a) }), a, a.submitted_at);
      if (!mail) continue;
      await save(a, mail);
      await say(mail.id, `${a.company} confirmed your “${a.role}” application by email (“${mail.subject}”). I've marked it applied.`);
    }
    const mails = open.length ? (await search({ query: SENT_QUERY.replace(/newer_than:\d+d/, "newer_than:14d"), max: 25 })).filter(m => !seen.has(m.id)) : [];
    for (const a of mails.length ? open : []) {
      const hit = sentBefore({ company: a.company, title: a.role, url: a.url }, mails.filter(m => !seen.has(m.id)));
      if (!hit) continue;
      if (hit.same) {
        await save(a, hit.mail);
        await say(hit.mail.id, `${a.company} confirmed your “${a.role}” application by email (“${hit.mail.subject}”), so I've marked it applied.`);
      } else if (Date.parse(hit.mail.date || 0) > (a.t || 0) && !apps.some(x => lower(x.company) === lower(a.company) && !["saved", "drafted"].includes(x.status))) {
        seen.add(hit.mail.id);
        await say(hit.mail.id, `${a.company} emailed “${hit.mail.subject}”, but it doesn't say which role. If it's for “${a.role}”, tell me “I applied to ${a.company}” and I'll mark it.`);
      }
    }
  } catch (e) {
    // Said once a day, and only when something is waiting on it.
    const problem = /expired|reconnect|not connected|401/i.test(e?.message || "") ? "expired" : "error";
    if (problem === "expired" && waiting.length && now() - (data.mailProblemAt || 0) > DAY) {
      await store.patchState(userId, { mailProblemAt: now() });
      await say(`gmail_${now()}`, `I can't check Gmail for ${waiting[0].company}'s confirmation: your Google connection has expired. Reconnect Google in Settings and I'll look again.`);
    }
    return { notes, changed, problem, ...(changed ? { jobs: data.jobs } : {}) };
  } finally {
    if (seen.size !== (data.mailSeen || []).length) await store.patchState(userId, { mailSeen: [...seen].slice(-SEEN_CAP) });
  }
  return { notes, changed, ...(changed ? { jobs: data.jobs } : {}) };
}
