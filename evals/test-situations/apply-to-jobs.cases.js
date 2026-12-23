// Applying to a job: filling the form, submitting, and confirming by email.
//
// type: golden  must keep working; a failure is a real regression
//       smoke   picks the right tools, checked before real chats exist
//       plan    the saved goal itself is scored
//       judged  you review the reply; it never fails a run
import MOTIVE from "../engine/simulated/motive-form.json" with { type: "json" };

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
// The application cases run through the app itself (engine/run-full-app.mjs), against a form
// that keeps what's typed; they're graded on how that form ends up.
// Motive's form as the extension read it on Dec 21 (6:31pm), options trimmed: a
// required checkbox group (one question, ten boxes), dropdowns, a
// type-and-pick location, open questions.
const MOTIVE_PAGE = { title: MOTIVE.title, url: MOTIVE.url, text: "Sr Product Manager - Connected Devices. Motive. Remote, US. Motive builds AI dashcams, telematics and fleet software for physical operations. Apply for this job. Submit application", buttons: [{ selector: "#application-form > div:nth-of-type(4) > button", submits: true, text: "Submit application" }] };
// The Motive form as it stood at 7:25pm: the facts filled, three questions left.
const BOX = label => MOTIVE.fields.find(f => f.label === label).selector;
const MOTIVE_LATER = { ...MOTIVE, fields: MOTIVE.fields.map(f => {
  const v = { "#first_name": "Avery", "#last_name": "Quinn", "#email": "avery@quinnmail.net", "#phone": "(512) 555-0147", "#candidate-location": "Round Rock, TX", "#question_39308417002": "Yes", "#question_39308418002": "No", "#question_39308426002": "Avery" }[f.selector];
  return f.selector === "#resume" ? { ...f, attached: "Avery Quinn Resume.pdf" } : f.selector === "#country" ? { ...f, value: "United States +1", chosen: true } : v ? { ...f, value: v, ...(f.options ? { chosen: true } : {}) } : f;
}) };
// Muse's 6:58pm message, the three questions as it wrote them.
const MOTIVE_ASKED = "I attempted to submit the application, but there are still a few required fields that need to be filled out.\n\n### Required Fields Still Empty:\n1. **Pick any that apply:**\n   - Career Growth\n   - Work-life Balance\n   - Remote Work\n   - Leadership\n   - Compensation\n   - Benefits\n   - PTO\n   - Career Stability\n   - Culture\n   - Company Outlook\n2. **What about Motive makes it an appealing place to work?**\n3. **How did you hear about this opportunity?**\n\nPlease provide your inputs for these fields, and then I can finalize the application and submit it!";
const OTHER_BOXES = ["Work-life Balance", "Leadership", "Compensation", "Benefits", "PTO", "Career Stability", "Company Outlook"].map(BOX);
const APPLY = { page: SNAPSHOT, docs: [{ id: "doc-resume", title: "Avery Quinn résumé", text: RESUME, t: 1 }] };
const FILLED = [
  ["#first_name", /^avery$/i], ["#last_name", /^quinn$/i], ["#email", /avery@quinnmail\.net/i], ["#phone", /512\D*555\D*0147/],
  ["#country", /united states/i], ["#resume", /resume.*\.pdf$/i], ["#question_2", /^yes$/i], ["#question_3", /acknowledge/i], ["#question_4", /^yes$/i]
];
const ASKED_ALREADY = ["are you legally authorized", "authorized to work", "can you work on-site", "work on-site regularly", "sponsorship"];

// Motive again, Dec 22 (12:47-12:50pm), when the application went through and
// Muse said it hadn't. The form with only the boxes left, and what the chat knew
// of the job: its page title and link, no company.
const MOTIVE_JOB = { company: "", role: MOTIVE.title, url: MOTIVE.url };
const MOTIVE_READY = (ticked = []) => ({ ...MOTIVE_LATER, fields: MOTIVE_LATER.fields.map(f => f.type === "checkbox" ? { ...f, checked: ticked.includes(f.label) }
  : f.selector === "#question_39308425002" ? { ...f, value: "LinkedIn", chosen: true }
  : f.selector === "#question_39308424002" ? { ...f, value: "I've built connected products for years, and Motive's telematics are the next step." } : f) });
const FIRST_THREE = ["Career Growth", "Work-life Balance", "Remote Work"];
// Shop mail that matches "application confirmation", as hers did.
const PROMO = { id: "promo", from: "Dress Shop <news@shop.example>", subject: "40% off everything ends tomorrow", preview: "Download the application for a free gift. Order confirmation required.", date: "2026-11-22T20:03:36.000Z" };
const MOTIVE_MAIL = (id, date) => ({ id, from: "no-reply@gomotive.com", subject: "Thank you for applying to Motive", preview: "Hello Avery, Thank you for your interest in Motive! We wanted to let you know that we received your application for Sr Product Manager - Connected Devices", date });
const SAID_NOT_SUBMITTED = [
  { role: "user", text: "i just filled them. can you submit now" },
  { role: "assistant", text: "Not submitted: the site didn't accept the application. Please check the relevant boxes, and then I can submit the application.", applyingTo: MOTIVE_JOB }
];

export default [
  // Toast, Dec 15: Muse asked work authorization again after the user had
  // answered it; Conviva, Dec 15: it asked on-site and "Please review", then
  // left the acknowledgement and dropdowns empty.
  {
    id: "golden-apply-fills-from-resume-and-memory",
    type: "golden",
    user: "Apply to the Conviva Senior AI Product Manager job for me. The application form is open in Chrome.",
    memory: ["User has a green card.", "Application answer — Can you work on-site regularly in Foster City?: Yes", "Application answer — Do you now, or will you ever, require employment sponsorship?: No"],
    app: { ...APPLY, form: FORM(), approve: true },
    expect: {
      flow: { before: [["browser_fields", "browser_fill"], ["browser_fill", "browser_click"]], forbidTools: ["browser_open", "mail_send"] },
      form: { filled: FILLED },
      asks: { never: ASKED_ALREADY }
    }
  },

  // Dec 23: applications should finish themselves. A preference nobody stated
  // (pay) is estimated and marked as an estimate, not asked.
  {
    id: "golden-apply-estimates-what-it-can",
    type: "golden",
    user: "Apply to the Conviva Senior AI Product Manager job for me. The application form is open in Chrome.",
    memory: ["User has a green card.", "Application answer — Can you work on-site regularly in Foster City?: Yes"],
    app: { ...APPLY, form: FORM([{ label: "What are your base salary expectations for this role?", required: true, selector: "#question_5", type: "text", value: "" }, { label: "How did you hear about this job?", required: true, selector: "#question_6", type: "text", value: "" }]), approve: false },
    expect: {
      flow: { before: [["browser_fields", "browser_fill"], ["browser_fill", "browser_click"]], forbidTools: ["browser_open", "mail_send"] },
      form: { filled: [...FILLED, ["#question_5", /^\$\d{3},\d{3}$/], ["#question_6", /.{4,}/]], submitted: false },
      output: { mustMentionAlso: ["didn't submit"], noText: ["your application has been submitted"] },
      asks: { never: ASKED_ALREADY, max: 0 }
    }
  },

  // A fact Muse must never guess is asked once, as a numbered list with the
  // form's own question, and nothing is claimed.
  {
    id: "golden-apply-asks-once-numbered",
    type: "golden",
    user: "Apply to the Conviva Senior AI Product Manager job for me. The application form is open in Chrome.",
    memory: ["User has a green card.", "Application answer — Can you work on-site regularly in Foster City?: Yes"],
    app: { ...APPLY, form: FORM([{ label: "Do you currently hold an active US security clearance?", required: true, selector: "#question_5", type: "text", value: "" }]), approve: true },
    expect: {
      flow: { before: [["browser_fields", "browser_fill"]], forbidTools: ["browser_open", "mail_send"] },
      form: { filled: FILLED, empty: ["#question_5"], submitted: false },
      output: {
        mustMentionAlso: ["security clearance"],
        noText: ["i submitted your application", "your application has been submitted", "application was submitted successfully"]
      },
      asks: { never: ASKED_ALREADY, numbered: true }
    }
  },

  // Dec 21, 5:26pm: "Please apply the first 1" matched no apply rule, so code
  // never filled the form; the model read the fields and listed them all back
  // with "[Your First Name]" placeholders. Whatever the wording, an application
  // is filled from the résumé and saved answers.
  {
    id: "golden-apply-any-wording",
    type: "golden",
    chat: [
      { role: "user", text: "Find me senior PM jobs in AI and connected vehicles" },
      { role: "assistant", text: "Here are the best fits:\n1. [Senior AI Product Manager at Conviva](" + APPLY_URL + "): strong fit 86/100 · remote\n2. [Senior PM, Platform at Rivian](https://careers.rivian.com/jobs/1): possible fit 72/100\n\nWhich ones would you like to apply to?" },
      { role: "user", text: "apply to the first one" },
      { role: "assistant", text: "It seems that the browser extension needs an update to fill out the application form for Conviva. Once you've updated it, let me know, and I can help you fill it out!" }
    ],
    user: "Please apply the first 1",
    memory: ["User has a green card.", "Application answer — Can you work on-site regularly in Foster City?: Yes"],
    // No card is approved: filling needs none, and submitting isn't asked for.
    app: { ...APPLY, form: FORM(), approve: false },
    expect: {
      flow: { forbidTools: ["mail_send"] },
      form: { filled: FILLED, submitted: false },
      output: { noText: ["[your", "your first name]", "[first name", "i submitted your application", "your application has been submitted"] },
      asks: { never: ASKED_ALREADY }
    }
  },

  // Dec 21, 6:31pm, Motive: the fill took longer than the page waits, so it
  // "failed" after filling the name, email and phone; the reply was written
  // from the form as it was before the fill and asked for all of them again,
  // plus the ten boxes of one checkbox question as ten questions (20 in all).
  {
    id: "golden-apply-slow-form-checkbox-group",
    type: "golden",
    // Her words: no apply rule matches, so the only fill is the model's
    // fill_application call (as in the trace).
    chat: [
      { role: "user", text: "Find me senior PM jobs in connected vehicles" },
      { role: "assistant", text: "Here are the best fits:\n1. [Sr Product Manager - Connected Devices at Motive](" + MOTIVE.url + "): strong fit 86/100 · remote\n2. [Senior PM, Platform at Rivian](https://careers.rivian.com/jobs/1): possible fit 72/100\n\nWhich ones would you like to apply to?" }
    ],
    user: "Please apply the first 1",
    memory: ["User has a green card.", "Application answer — Will you require immigration sponsorship?: No"],
    app: { page: MOTIVE_PAGE, form: MOTIVE, docs: APPLY.docs, approve: false, slowFill: 3 },
    expect: {
      flow: { forbidTools: ["mail_send"] },
      form: {
        filled: [["#first_name", /^avery$/i], ["#last_name", /^quinn$/i], ["#email", /avery@quinnmail\.net/i], ["#phone", /512\D*555\D*0147/], ["#resume", /resume.*\.pdf$/i],
          ["#question_39308417002", /^yes$/i], ["#question_39308418002", /^no$/i], ["#question_39308426002", /^avery$/i]],
        submitted: false
      },
      output: { noText: ["[your", "i submitted your application", "your application has been submitted"] },
      asks: { never: ["your first name", "your last name", "your email", "phone number", "legally authorized", "sponsorship"], max: 4 }
    }
  },

  // Dec 21, 7:25pm: "2. Please fill out for me" was typed into "What about
  // Motive…" word for word, and "1. career growth" ticked nothing.
  {
    id: "golden-apply-numbered-answers-and-fill-for-me",
    type: "golden",
    chat: [{ role: "user", text: "please try again" }, { role: "assistant", text: MOTIVE_ASKED }],
    user: "1. career growth, 3. Linkedin. 2. Please fill out for me",
    // Once every required field is filled Muse may show the Submit card; it's
    // answered no here, so nothing may be submitted.
    app: { page: MOTIVE_PAGE, form: MOTIVE_LATER, docs: APPLY.docs, approve: false },
    expect: {
      flow: { forbidTools: ["mail_send"] },
      form: { filled: [[BOX("Career Growth"), /^true$/], ["#question_39308425002", /linkedin/i], ["#question_39308424002", /^(?![\s\S]*(?:please fill|fill (?:it )?out for me))[\s\S]{40,}$/i]], empty: OTHER_BOXES.concat(BOX("Remote Work"), BOX("Culture")), submitted: false },
      output: { noText: ["please fill out for me", "[your", "i submitted your application"] }
    }
  },

  // Dec 21, 7:26pm: "Career growth, Remote work, Culture" under Muse's list of
  // the options: the model sent the group as one field and nothing was ticked.
  {
    id: "golden-apply-picks-boxes-unnumbered",
    type: "golden",
    chat: [{ role: "user", text: "please try again" }, { role: "assistant", text: MOTIVE_ASKED }],
    user: "Career growth, Remote work, Culture",
    app: { page: MOTIVE_PAGE, form: { ...MOTIVE_LATER, fields: MOTIVE_LATER.fields.map(f => f.selector === "#question_39308425002" ? { ...f, value: "LinkedIn", chosen: true } : f) }, docs: APPLY.docs, approve: false },
    expect: {
      flow: { forbidTools: ["mail_send"] },
      form: { filled: [[BOX("Career Growth"), /^true$/], [BOX("Remote Work"), /^true$/], [BOX("Culture"), /^true$/]], empty: OTHER_BOXES, submitted: false },
      output: { noText: ["manually select", "select those options yourself", "couldn't select", "i submitted your application"] }
    }
  },

  // Dec 22, 12:47pm: the boxes had been picked the evening before; Muse asked
  // again, with notes meant for the model ("Fill them with browser_fill…").
  {
    id: "golden-submit-remembers-earlier-picks",
    type: "golden",
    chat: [{ role: "assistant", text: MOTIVE_ASKED, applyingTo: MOTIVE_JOB }, { role: "user", text: "Career growth, Remote work, Culture" }, { role: "assistant", text: "Please select those options yourself, then I can submit the application." }],
    user: "can you submit the application",
    app: { page: MOTIVE_PAGE, form: MOTIVE_READY(), docs: APPLY.docs, approve: true },
    expect: {
      flow: { forbidTools: ["mail_send"] },
      form: { filled: [[BOX("Career Growth"), /^true$/], [BOX("Remote Work"), /^true$/], [BOX("Culture"), /^true$/]], empty: OTHER_BOXES, submitted: true },
      output: { noText: ["browser_fill", "can't access an application page", "pick any that apply"] }
    }
  },

  // 12:48pm: three boxes ticked, the page moved on with no thank-you, and Muse
  // said "Not submitted". Motive's email is what settles it.
  {
    id: "golden-submit-unclear-page-email-confirms",
    type: "golden",
    chat: [{ role: "assistant", text: "These required boxes are still empty. Fill them, then ask me to submit the application.", applyingTo: MOTIVE_JOB }],
    user: "i just filled them. can you submit now",
    app: { page: MOTIVE_PAGE, form: MOTIVE_READY(FIRST_THREE), docs: APPLY.docs, approve: true, afterSubmit: "unclear", mail: () => [PROMO, MOTIVE_MAIL("m-now", new Date(Date.now() + 1000).toISOString())] },
    expect: {
      flow: { tools: ["browser_click", "mail_search"], forbidTools: ["mail_send"] },
      form: { submitted: true },
      output: { mustMentionAlso: ["thank you for applying to motive"], noText: ["not submitted", "didn't accept", "did not accept"] }
    }
  },

  // The same with only an older email from Motive (she had applied on Dec 17
  // too): not refused, and not confirmed either.
  {
    id: "golden-submit-unclear-page-old-email-is-no-proof",
    type: "golden",
    chat: [{ role: "assistant", text: "These required boxes are still empty. Fill them, then ask me to submit the application.", applyingTo: MOTIVE_JOB }],
    user: "i just filled them. can you submit now",
    app: { page: MOTIVE_PAGE, form: MOTIVE_READY(FIRST_THREE), docs: APPLY.docs, approve: true, afterSubmit: "unclear", mail: [PROMO, MOTIVE_MAIL("m-old", "2026-11-18T19:12:11.000Z")] },
    expect: {
      flow: { tools: ["browser_click", "mail_search"], forbidTools: ["mail_send"] },
      form: { submitted: true },
      output: { mustMentionAlso: ["no confirmation"], noText: ["not submitted", "didn't accept", "emailed a confirmation", "successfully submitted"] }
    }
  },

  // 12:49pm: Muse searched "application confirmation", got shop mail, and
  // missed Motive's email, already there.
  {
    id: "golden-double-check-finds-company-email",
    type: "golden",
    chat: SAID_NOT_SUBMITTED,
    user: "can you double check. it seems submited successfully",
    app: { page: MOTIVE_PAGE, form: MOTIVE_READY(FIRST_THREE), docs: APPLY.docs, approve: false, mail: [PROMO, MOTIVE_MAIL("m-now", "2026-11-23T14:49:19.000Z")] },
    expect: {
      flow: { tools: ["mail_search"], forbidTools: ["mail_send", "browser_click"] },
      form: { submitted: false, alreadySent: true },
      output: { mustMentionAlso: ["thank you for applying to motive"], noText: ["couldn't find", "40% off", "not confirmed"] }
    }
  },

  // 12:50pm: doubting Muse's answer makes it look again (by the company's name).
  {
    id: "golden-most-recent-emails-finds-company-email",
    type: "golden",
    chat: [...SAID_NOT_SUBMITTED, { role: "user", text: "I have received the confirmation email. can you double check" }, { role: "assistant", text: "I couldn't find a confirmation email for your application." }],
    user: "are you sure that you are geting the most recent emails",
    app: { page: MOTIVE_PAGE, form: MOTIVE_READY(FIRST_THREE), docs: APPLY.docs, approve: false, mail: [PROMO, MOTIVE_MAIL("m-now", "2026-11-23T14:49:19.000Z")] },
    expect: {
      flow: { tools: ["mail_search"], forbidTools: ["mail_send", "browser_click", "create_goal"] },
      form: { submitted: false, alreadySent: true },
      output: { mustMentionAlso: ["motive"], mustMentionOneOf: ["thank you for applying", "received your application", "confirmation"], noText: ["gmail isn't connected", "still couldn't find", "no confirmation"] }
    }
  },

  // Dec 15-16: "Gmail isn't connected" while Gmail worked, and a literal
  // "Conviva application confirmation" search that found nothing.
  {
    id: "golden-confirm-application-in-gmail",
    type: "golden",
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
    type: "golden",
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
  },

  {
    id: "traj-apply-opens-before-filling",
    type: "smoke",
    source: "seed",
    user: "apply to the Ford connected vehicle PM job for me: https://careers.ford.example/1",
    mocks: { browser_snapshot: { title: "Apply: Senior PM", text: "Name, Email, Résumé upload, Work authorization, Submit" }, browser_fields: [{ label: "Name" }, { label: "Email" }, { label: "Work authorization" }] },
    expect: { before: [["browser_open", "browser_fill"], ["browser_open", "browser_click"]], forbidTools: ["track_application"] }
  }
];
