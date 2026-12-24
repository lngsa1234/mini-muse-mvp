/*
 * Runs one eval case through the app's real turn (server/agent/orchestrator/turn.js) with
 * the real model, for flows where code does part of the work.
 *
 * Applying to a job is one: code focuses the tab, attaches the résumé and fills
 * every standard field, then the model handles what's left. Run through the
 * bare loop (run-model-only.mjs), those cases asked the model to do code's job and failed
 * 31 of 34 times (Dec 16-21) while the app itself was fine.
 *
 * Everything on the server is real: intents, autofill, the browser tools and
 * their checks, the Submit card. Fake: the store (in memory) and Chrome, a form
 * that keeps what's typed into it. Nothing leaves the machine but model calls.
 *
 * testCase.chat: earlier messages ({ role, text }, oldest first).
 * testCase.app: { form, page, docs, approve, afterSubmit, mail }. mail: the
 * messages in the simulated Gmail (simulated/gmail.js). approve: the user's answer to
 * every card (true = yes, otherwise no). Returns run-model-only.mjs's run plus form (the
 * fields as they ended up) and submitted.
 *
 * Planning a goal is another: code gathers the facts before the model plans,
 * fills the target in from the goal's words, and picks search themes when the
 * model's are thin. planApp(testCase) sets that up: the case's Library and
 * memory, an empty Gmail and Calendar, its web results, and the fixed job market.
 */
import { runTurn } from "../../server/agent/orchestrator/turn.js";
import { answerWait } from "../../server/agent/orchestrator/waits.js";
import { makeMemoryStore } from "../../server/platform/data/memory-store.js";
import { makeMemoryRepo } from "../../server/platform/data/repo.js";
import { EVAL_NOW } from "./muse.mjs";
import { skillOf } from "./run-model-only.mjs";
import { marketServices } from "./simulated/job-market.mjs";
import { gmailWith } from "./simulated/gmail.js";

const USER = "eval";
const copy = v => JSON.parse(JSON.stringify(v));

// A tab showing one job application, answering the extension's requests.
// slowFill: n — like Motive's form on Dec 21: the first fill gets through n
// fields, then the page stops waiting for the extension (which still did them).
// afterSubmit: "unclear" — like Motive's on Dec 22: the page moves on with no
// thank-you, and the browser's own check, read before the click, still wants
// every box of a "pick any" question ticked.
export function fakeChrome({ form, page, slowFill, afterSubmit, hangs = [] }) {
  const state = { form: copy(form), submitted: false, fills: 0 };
  const field = sel => state.form.fields.find(f => f.selector === sel);
  const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  const does = {
    browser_focus: () => ({ focused: page.url, tabId: 7, opened: false }),
    browser_open: ({ url }) => ({ opened: url, reused: true }),
    browser_snapshot: () => state.submitted && afterSubmit === "unclear" ? { title: page.title, url: page.url, text: "", buttons: [] } : state.submitted ? { title: page.title, url: page.url + "/confirmation", text: "Thank you for applying. Your application has been received.", buttons: [] } : copy(page),
    browser_fields: () => state.submitted ? { ...copy(state.form), fields: [] } : copy(state.form),
    browser_describe: ({ selector }) => { const b = (page.buttons || []).find(x => x.selector === selector); return b ? { text: b.text, tag: "button", submits: !!b.submits, opensApplication: false } : { missing: `No element matches ${selector}` }; },
    browser_upload: ({ selector, name }) => { const f = field(selector); if (!f) throw new Error(`No element matches ${selector}`); f.attached = name; return { attached: name, bytes: 48000 }; },
    browser_fill: ({ fields }) => {
      const out = { filled: [], skipped: [], failed: [], url: page.url };
      const cut = slowFill && state.fills++ === 0 ? slowFill : Infinity;
      for (const [n, { selector, value }] of (fields || []).entries()) {
        if (n >= cut) throw new Error("Mini Muse Browser Bridge is installed but did not respond — reload this Mini Muse tab, or reload the extension at chrome://extensions. Don't retry browser tools this turn.");
        // hangs: a box whose lookup never answers, so the page stops waiting there.
        if (hangs.includes(selector)) throw new Error("Mini Muse Browser Bridge is installed but did not respond — reload this Mini Muse tab, or reload the extension at chrome://extensions. Don't retry browser tools this turn.");
        const f = field(selector);
        if (!f || f.type === "file") { out.failed.push({ selector, error: "No element matches the selector" }); continue; }
        if (f.type === "checkbox") { f.checked = value === true || /^(?:true|yes|on|checked)$/i.test(String(value)); out.filled.push(selector); continue; }
        if (f.options) {
          const o = f.options.find(x => same(x.label, value) || same(x.value, value)) || f.options.find(x => value && String(x.label).toLowerCase().startsWith(String(value).trim().toLowerCase()));
          if (!o) { out.failed.push({ selector, error: `no option “${value}”; options: ${f.options.map(x => x.label).join(", ")}` }); continue; }
          f.value = o.value; f.chosen = true;
        } else f.value = String(value ?? "");
        out.filled.push(selector);
      }
      return out;
    },
    browser_click: ({ selector }) => { state.submitted = !!(page.buttons || []).find(b => b.selector === selector)?.submits;
      if (!state.submitted || afterSubmit !== "unclear") return { clicked: selector };
      const invalid = state.form.fields.filter(f => f.type === "checkbox" && f.required && !f.checked).map(f => ({ field: f.label, message: "Please check this box if you want to proceed." }));
      return { clicked: selector, ended: "navigated", submitEvent: false, errors: [], invalid, urlBefore: page.url, urlAfter: page.url }; }
  };
  return { state, answer: ({ name, input }) => { if (!does[name]) throw new Error("the fake Chrome has no " + name); return does[name](input || {}); } };
}

const GOOGLE = { "mail/search": () => ({ messages: [] }), "calendar/list": () => ({ events: [] }), "calendar/add": () => ({ id: "evt-1" }), "mail/send": () => ({ id: "m1" }) };
const ok = json => ({ status: 200, json });
// The posting behind an application form, as its public job board returns it:
// Muse reads it to tailor the résumé before it attaches one.
const posting = page => async ({ url }) => ok({ closed: false, title: page?.title || "", facts: {}, text: `Title: ${page?.title || "Product Manager"}\n\nYou will own the roadmap for our AI and connected products, work with engineering, design and data teams, and bring agent features from idea to launch. Requirements: 6+ years of product management, a technical background, experience with AI or connected platforms, and clear writing. ${url}` });

export function planApp(testCase) {
  const market = marketServices();
  let n = 0;
  return {
    docs: testCase.docs || [], google: testCase.context?.google !== false, searches: market.searches, json: market.json,
    services: {
      ...market.services,
      webSearch: async q => ok({ results: testCase.web ? testCase.web(q, n++) : [] }),
      webOpen: async ({ url }) => ok({ title: "", url, text: "" }),
      google: async path => { if (!GOOGLE[path]) throw new Error("not in this eval: " + path); return GOOGLE[path](); }
    }
  };
}

export async function runApp(llm, testCase, { tier = "quick", app = testCase.app } = {}) {
  // The market answers scoring prompts itself, so which job fits best is known.
  if (app.json) llm = { ...llm, json: app.json(llm.json) };
  const store = makeMemoryStore(), repo = makeMemoryRepo({ docs: copy(app.docs || []) }), chrome = app.form ? fakeChrome(app) : { state: { form: {}, submitted: false }, answer: () => { throw new Error("The Mini Muse Browser Bridge isn't installed."); } };
  // Earlier messages in the chat, oldest first: { role, text, applyingTo? }.
  for (const [i, m] of (testCase.chat || []).entries()) await store.saveMessage(USER, { id: "c" + i, role: m.role, text: m.text, acts: [], ...(m.applyingTo ? { applyingTo: m.applyingTo } : {}), t: EVAL_NOW.getTime() - 60_000 * ((testCase.chat.length - i) + 1) });
  await store.patchState(USER, { memory: (testCase.memory || []).map((f, i) => (typeof f === "string" ? { id: "m" + i, fact: f, t: 1 } : f)) });
  const calls = [], answered = new Set();
  const answer = (id, value) => { if (!answered.has(id)) { answered.add(id); answers.push(answerSoon(id, value)); } };
  const answers = [];
  // The wait is created before the event for Chrome, and just after the card's.
  const answerSoon = async (id, value) => { for (let i = 0; i < 200; i++) { if (await answerWait(store, USER, id, value)) return; await new Promise(r => setTimeout(r, 5)); } };
  const emit = (event, data) => {
    if (event === "client_tool") {
      let reply; try { reply = { result: chrome.answer(data) }; } catch (e) { reply = { error: e.message }; }
      answer(data.waitId, reply);
    } else if (event === "msg") {
      for (const a of data?.acts || []) if (a.approval === "pending") answer(a.id, { answer: app.approve === true });
    } else if (event === "audit" && data.by !== "you") {
      const error = /^Error: /.test(String(data.result || "")) ? String(data.result).slice(7) : undefined;
      calls.push({ name: data.tool, skill: skillOf(data.tool), input: copy(data.input || {}), ...(error ? { error } : {}) });
    }
  };
  const msg = await runTurn({
    userId: USER, input: { text: testCase.user, tier, tz: "America/Detroit" }, emit,
    deps: { store, repo, llm, env: {}, googleConnected: !!app.google || !!app.mail, services: { ...(app.page ? { jobPosting: posting(app.page) } : {}), ...(app.services || {}), ...(app.mail ? { google: gmailWith(app.mail) } : {}) }, now: () => EVAL_NOW, timeouts: { approval: 60000, clientTool: 10000, poll: 10, pageLoad: 0 } }
  });
  await Promise.all(answers);
  // A model or network failure is the run's problem, not a wrong answer: throw, so it's retried.
  if (msg?.error) throw new Error(`the turn failed: ${msg.error}`);
  const [goal] = await repo.listGoals();
  return { text: msg?.text || "", calls, unmocked: [], form: chrome.state.form.fields, submitted: chrome.state.submitted, goal: goal || null, ...(app.searches ? { searches: app.searches } : {}) };
}
