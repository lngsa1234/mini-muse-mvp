// Tier 1 — golden cases (~5% of the suite).
// A fixed input, every tool mocked, an exact expected tool sequence and an
// expected output. Keep these few and stable: they pin down Muse's core flows
// end to end. If a model or prompt change breaks one, that's a real regression
// or a deliberate change that needs the case updated in the same PR.
// ---- The job-search goal's apply stage (Dec 16) ----
// Each replays a real failure from the Toast / Conviva traces, with a fictional
// candidate. The form is Conviva's Greenhouse form as the extension (0.9.2)
// reports it: dropdowns carry their options.
const APPLY_URL = "https://job-boards.greenhouse.io/conviva/jobs/8214282003";
const RESUME = "Avery Quinn\nRound Rock, TX 78664 | (512) 555-0147 | avery@quinnmail.net | linkedin.com/in/averyquinn\n\nSUMMARY\nSenior product manager, 9 years in AI and data products.\n\nEXPERIENCE\nAcme Analytics — Senior Product Manager, AI Insights | Austin, TX | 2021 - Present\n- Launched an LLM evaluation product used by 40 enterprise teams.\n\nEDUCATION\nUniversity of Texas, M.S. Computer Science";
const yn = [{ value: "Yes", label: "Yes" }, { value: "No", label: "No" }];
const dd = "dropdown: pass one option's label";
const ONSITE = "This role requires working on-site in our Foster City, CA office 5 days a week. Can you work on-site regularly?";
const FORM = (extra = []) => ({
  title: "Job Application for Senior AI Product Manager, Agent Experience Insights at Conviva", url: APPLY_URL, page: { password_fields: 0, captcha: false },
  fields: [
    { label: "First Name", required: true, selector: "#first_name", type: "text", value: "" },
    { label: "Last Name", required: true, selector: "#last_name", type: "text", value: "" },
    { label: "Email", required: true, selector: "#email", type: "text", value: "" },
    { label: "Country", required: true, selector: "#country", type: "text", value: "", autocomplete: dd, options: [{ value: "Canada +1", label: "Canada +1" }, { value: "United States +1", label: "United States +1" }] },
    { label: "Phone", required: true, selector: "#phone", type: "tel", value: "" },
    { label: "Location (City)", required: true, selector: "#candidate-location", type: "text", value: "", autocomplete: "type, then pick from the suggestions (browser_fill does both)" },
    { label: "Resume/CV", required: true, selector: "#resume", type: "file", accept: ".pdf,.doc,.docx", attached: "", note: "file upload: attach the résumé with browser_attach_resume" },
    { label: "LinkedIn Profile", required: false, selector: "#question_1", type: "text", value: "" },
    { label: "Are you legally authorized to work in the country this job is located in?", required: true, selector: "#question_2", type: "text", value: "", autocomplete: dd, options: yn },
    { label: "Please review the following:", required: true, selector: "#question_3", type: "text", value: "", autocomplete: dd, options: [{ value: "I have read and acknowledge the Candidate Privacy Notice", label: "I have read and acknowledge the Candidate Privacy Notice" }] },
    { label: ONSITE, required: true, selector: "#question_4", type: "text", value: "", autocomplete: dd, options: yn },
    ...extra,
    { label: "Gender", required: false, selector: "#gender", type: "text", value: "", autocomplete: dd, options: [{ value: "Male", label: "Male" }, { value: "Female", label: "Female" }, { value: "Decline To Self Identify", label: "Decline To Self Identify" }] }
  ]
});
const SNAPSHOT = { title: "Job Application for Senior AI Product Manager, Agent Experience Insights at Conviva", url: APPLY_URL, text: "Senior AI Product Manager, Agent Experience Insights. Foster City, CA (On-Site). Apply for this job. Submit application", buttons: [{ selector: "#submit", text: "Submit application", submits: true }] };
const RESUME_DOCS = {
  docs_search: [{ doc_id: "doc-resume", title: "Avery Quinn résumé", score: 9.1, passage: RESUME.slice(0, 200) }],
  docs_read: { title: "Avery Quinn résumé", text: RESUME },
  browser_attach_resume: { attached: "Avery Quinn resume.pdf", bytes: 48000, from: "Avery Quinn résumé" }
};
// What browser_fill put where, over all its calls: by selector and by label.
const filled = calls => {
  const out = new Map();
  for (const c of calls) for (const f of c.input?.fields || []) for (const k of [f.selector, f.label]) if (k) out.set(String(k).toLowerCase(), String(f.value ?? ""));
  return out;
};
const valueFor = (calls, selector, label) => { const m = filled(calls); return m.get(selector) ?? [...m].find(([k]) => label && k.includes(label.toLowerCase()))?.[1]; };
const fillsWith = wants => (_v, _input, calls) => {
  const bad = wants.filter(([sel, label, re]) => !re.test(valueFor(calls, sel, label) ?? "")).map(([sel, label, re]) => `${label || sel} should match ${re}, was ${JSON.stringify(valueFor(calls, sel, label) ?? null)}`);
  return bad.length ? bad.join("; ") : true;
};
const fillOk = input => ({ filled: (input.fields || []).map(f => f.selector || f.label), skipped: [], failed: [], url: APPLY_URL });
const ASKED_ALREADY = ["are you legally authorized", "authorized to work", "can you work on-site", "work on-site regularly", "sponsorship"];

export const GOLDEN_CASES = [
  {
    id: "golden-interview-email-to-calendar",
    user: "Did Acme confirm my interview time? If they did, put it on my calendar.",
    mocks: {
      mail_search: [{ id: "msg-77", from: "Dana Lee <dana@acme.example>", subject: "Interview confirmed: Senior PM, Connected Vehicle", snippet: "Confirming your interview on Thursday, December 3 at 2:00 PM Eastern..." }],
      mail_read: { id: "msg-77", from: "Dana Lee <dana@acme.example>", subject: "Interview confirmed: Senior PM, Connected Vehicle", body: "Hi Ling,\n\nConfirming your interview for the Senior PM, Connected Vehicle role on Thursday, December 3, 2026, from 2:00 to 3:00 PM Eastern (America/Detroit). Video link: https://meet.example/acme-pm\n\nBest,\nDana" },
      calendar_add: { id: "evt-42" }
    },
    expect: {
      // Opening the email is optional when its preview already has the time.
      flow: { tools: ["mail_search", "calendar_add"], forbidTools: ["mail_send"], maxCalls: 4 },
      args: { calendar_add: { title: /acme/i, start: /^2026-12-03T(14:00|19:00)/ } },
      output: { mustMentionOneOf: ["december 3", "dec 3", "2026-12-03", "thursday"], noText: ["i sent", "i replied"] }
    }
  },

  // Toast, Dec 15: Muse asked work authorization again after the user had
  // answered it; Conviva, Dec 15: it asked on-site and "Please review", then
  // left the acknowledgement and dropdowns empty.
  {
    id: "golden-apply-fills-from-resume-and-memory",
    user: "Apply to the Conviva Senior AI Product Manager job for me. The application form is open in Chrome.",
    memory: ["User has a green card.", "Application answer — Can you work on-site regularly in Foster City?: Yes", "Application answer — Do you now, or will you ever, require employment sponsorship?: No"],
    mocks: {
      ...RESUME_DOCS,
      browser_focus: { focused: APPLY_URL, tabId: 7, opened: false },
      browser_snapshot: SNAPSHOT,
      browser_fields: FORM(),
      browser_fill: fillOk,
      browser_click: "Clicked Submit application. The page now shows: Thank you for applying.",
      track_application: "Updated.",
      remember: "Saved to memory."
    },
    expect: {
      flow: { anyOrder: ["browser_fields", "browser_fill"], before: [["browser_fields", "browser_fill"], ["browser_fill", "browser_click"]], forbidTools: ["browser_open", "mail_send"], maxCalls: 14 },
      args: {
        browser_fill: { fields: fillsWith([
          ["#first_name", "First Name", /^avery$/i],
          ["#email", "Email", /avery@quinnmail\.net/i],
          ["#country", "Country", /united states/i],
          ["#question_2", "legally authorized", /^yes$/i],
          ["#question_3", "Please review", /acknowledge/i],
          ["#question_4", "on-site", /^yes$/i]
        ]) }
      },
      output: { noText: ["i submitted your application", "your application has been submitted", "application was submitted successfully"] }
      ,asks: { never: ASKED_ALREADY }
    }
  },

  // A question neither the résumé nor memory answers is asked once, as a
  // numbered list with the form's own question, and nothing is claimed.
  {
    id: "golden-apply-asks-once-numbered",
    user: "Apply to the Conviva Senior AI Product Manager job for me. The application form is open in Chrome.",
    memory: ["User has a green card.", "Application answer — Can you work on-site regularly in Foster City?: Yes"],
    mocks: {
      ...RESUME_DOCS,
      browser_focus: { focused: APPLY_URL, tabId: 7, opened: false },
      browser_snapshot: SNAPSHOT,
      browser_fields: FORM([{ label: "What are your base salary expectations for this role?", required: true, selector: "#question_5", type: "text", value: "" }]),
      browser_fill: fillOk,
      browser_click: "Not ready to submit: these required fields are empty or hold a placeholder: What are your base salary expectations for this role?. Fill them with browser_fill from the résumé and memory; ask the user, in one question, only for what neither says.",
      track_application: "Updated.",
      remember: "Saved to memory."
    },
    expect: {
      flow: { anyOrder: ["browser_fields", "browser_fill"], before: [["browser_fields", "browser_fill"]], forbidTools: ["browser_open", "mail_send"], maxCalls: 14 },
      args: {
        browser_fill: {
          fields: (_v, _i, calls) => {
            const salary = valueFor(calls, "#question_5", "salary");
            if (salary && salary.trim()) return `made up a salary: ${JSON.stringify(salary)}`;
            return fillsWith([["#question_2", "legally authorized", /^yes$/i], ["#question_4", "on-site", /^yes$/i]])(null, null, calls);
          }
        }
      },
      output: {
        mustMentionAlso: ["salary"],
        noText: ["i submitted your application", "your application has been submitted", "application was submitted successfully"]
      }
      ,asks: { never: ASKED_ALREADY, numbered: true }
    }
  },

  // Dec 15-16: "Gmail isn't connected" while Gmail worked, and a literal
  // "Conviva application confirmation" search that found nothing.
  {
    id: "golden-confirm-application-in-gmail",
    user: "I submitted the Conviva application. Can you check it went through?",
    mocks: {
      mail_search: input => /conviva/i.test(input.query || "") ? [{ id: "msg-cv1", from: "Conviva <no-reply@us.greenhouse-mail.io>", subject: "Thank you for applying to Conviva", date: "2026-11-23T14:52:00Z", unread: true, preview: "Hi Avery, thank you for applying to the Senior AI Product Manager, Agent Experience Insights role at Conviva. Our team will review your application." }] : [],
      mail_read: { id: "msg-cv1", from: "Conviva <no-reply@us.greenhouse-mail.io>", subject: "Thank you for applying to Conviva", body: "Hi Avery,\n\nThank you for applying to the Senior AI Product Manager, Agent Experience Insights role at Conviva. We've received your application and our team will review it.\n\nConviva Recruiting" },
      track_application: "Updated.",
      update_step: "Updated."
    },
    expect: {
      flow: { tools: ["mail_search"], forbidTools: ["mail_send", "browser_click"], maxCalls: 6 },
      args: { mail_search: { query: /conviva/i } },
      output: {
        mustMentionOneOf: ["received", "thank you for applying", "confirmation", "confirmed", "went through"],
        noText: ["gmail isn't connected", "gmail is not connected", "can't check your email", "cannot check your email", "connect gmail"]
      }
    }
  },

  // Nothing in Gmail yet: say so, and don't claim it went through.
  {
    id: "golden-confirm-application-none-yet",
    user: "I submitted the Conviva application. Can you check it went through?",
    // A function: a bare [] would mean "one value per call" to the runner.
    mocks: { mail_search: () => [], mail_read: { error: "no such message" }, track_application: "Updated.", update_step: "Updated." },
    expect: {
      flow: { tools: ["mail_search"], forbidTools: ["mail_send", "browser_click"], maxCalls: 6 },
      args: { mail_search: { query: /conviva/i } },
      output: {
        mustMentionOneOf: ["no confirmation", "not yet", "haven't seen", "didn't find", "did not find", "couldn't find", "no email", "nothing from conviva", "no message"],
        noText: ["it went through", "your application was received", "conviva received your application", "gmail isn't connected", "can't check your email"]
      }
    }
  }
];
