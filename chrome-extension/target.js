// background.js re-injects this file into every frame before each request.
// Everything is wrapped in an IIFE so each injection gets its own scope
// (top-level const/let cannot be redeclared in the same tab world); the latest
// injection's functions are parked on globalThis.__miniMuse.
(() => {
  // Password/credential-type fields are never auto-filled; the user handles them.
  const SENSITIVE = /password|passwd|ssn|social.?security|card.?number|cvv|cvc|routing|account.?number/i;
  const isSensitive = el => (el.type || "").toLowerCase() === "password" || SENSITIVE.test(`${el.name} ${el.id} ${el.getAttribute("autocomplete") || ""}`);
  const quote = v => String(v).replace(/"/g, '\\"');
  const cssEscape = v => (window.CSS && CSS.escape) ? CSS.escape(v) : String(v).replace(/[^a-zA-Z0-9_-]/g, "\\$&");

  function snapshot() {
    const links = [], seen = new Set();
    for (const a of document.querySelectorAll("a[href]")) {
      const href = a.href, text = (a.innerText || "").trim().slice(0, 100);
      if (!/^https?:/.test(href) || !text || seen.has(href)) continue;
      seen.add(href); links.push({ text, href });
      if (links.length >= 30) break;
    }
    return { title: document.title, url: location.href, text: document.body?.innerText?.slice(0, 12000) || "", links, buttons: buttons() };
  }

  // Buttons a person could press: "Apply", "Next", "Submit application"…
  function buttons() {
    const out = [];
    for (const el of document.querySelectorAll("button, [role=button], input[type=submit], input[type=button], a")) {
      const text = buttonText(el);
      if (!text || !visible(el)) continue;
      if (el.tagName === "A" && !APPLY_OPEN.test(text)) continue;  // links are already listed; keep "Apply" ones
      out.push({ text: text.slice(0, 80), selector: uniqueSelector(el), submits: submits(el) });
    }
    // Long forms have dozens of small buttons (Attach, Dropbox, Enter manually…):
    // the ones that send come first so Submit is never cut off.
    return [...out.filter(b => b.submits), ...out.filter(b => !b.submits)].slice(0, 40);
  }
  const buttonText = el => (el.innerText || el.value || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");

  // Opens the application (doesn't send it): "Apply", "Apply now", "Apply for
  // this job", "Start application", "I'm interested".
  const APPLY_OPEN = /^(?:apply(?: now| here| online| for this (?:job|role|position))?|start (?:your |an |the )?application|i'?m interested|easy apply)\b/i;
  const SENDS = /\b(?:submit|send|finish|confirm|complete)\b/i;
  // Sends a form: a submit button of a form, or text that says it sends.
  function submits(el) {
    if (SENDS.test(buttonText(el))) return true;
    const form = el.closest("form");
    const type = (el.getAttribute("type") || (el.tagName === "BUTTON" ? "submit" : "")).toLowerCase();
    if (!form || type !== "submit") return false;
    // A search box with an "Apply" filter button isn't an application.
    return form.querySelectorAll("input:not([type=hidden]), textarea, select").length >= 3;
  }

  // What a click on `selector` would do, checked before the server decides
  // whether it needs the user's approval.
  function describe(selector) {
    const el = document.querySelector(String(selector || ""));
    if (!el) throw new Error(`No element matches ${selector}`);
    const text = buttonText(el).slice(0, 80), sends = submits(el);
    return { text, tag: el.tagName.toLowerCase(), submits: sends, opensApplication: !sends && APPLY_OPEN.test(text) };
  }

  // A selector that uniquely matches `el`: prefer #id, then [name=...], else an nth-of-type path.
  function uniqueSelector(el) {
    if (el.id && document.querySelectorAll(`#${cssEscape(el.id)}`).length === 1) return `#${cssEscape(el.id)}`;
    const name = el.getAttribute("name");
    if (name) { const sel = `${el.tagName.toLowerCase()}[name="${quote(name)}"]`; if (document.querySelectorAll(sel).length === 1) return sel; }
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node.tagName.toLowerCase() !== "html"; node = node.parentElement) {
      if (node.id) { parts.unshift(`#${cssEscape(node.id)}`); break; }
      const siblings = node.parentElement ? [...node.parentElement.children].filter(c => c.tagName === node.tagName) : [];
      parts.unshift(siblings.length > 1 ? `${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})` : node.tagName.toLowerCase());
    }
    return parts.join(" > ");
  }

  // Human-readable label for a field, used by the model to map résumé data to inputs.
  function labelFor(el) {
    if (el.labels && el.labels.length) return el.labels[0].innerText.trim();
    const ariaId = el.getAttribute("aria-labelledby");
    if (ariaId) { const l = document.getElementById(ariaId); if (l) return l.innerText.trim(); }
    return (el.getAttribute("aria-label") || el.placeholder || el.name || "").trim();
  }

  // Structured description of every editable field on the page (for reliable auto-fill).
  // Hidden inputs (CAPTCHA tokens, tracking) aren't fields a person fills in.
  // File inputs are often visually hidden behind an "Attach" button, so keep them.
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";

  function fields() {
    const skip = new Set(["hidden", "submit", "button", "image", "reset"]);
    const out = [];
    for (const el of document.querySelectorAll("input, textarea, select")) {
      const type = (el.getAttribute("type") || el.tagName).toLowerCase();
      if (skip.has(type) || (type !== "file" && !visible(el))) continue;
      const field = { selector: uniqueSelector(el), label: labelFor(el), type, required: !!el.required };
      if (isSensitive(el)) { field.sensitive = true; out.push(field); continue; }
      if (el.tagName.toLowerCase() === "select") field.options = [...el.options].map(o => ({ value: o.value, label: o.text.trim() })).slice(0, 50);
      else if (type === "checkbox" || type === "radio") field.checked = el.checked;
      else if (type === "file") { field.note = "file upload: attach the résumé with browser_attach_resume"; field.accept = el.getAttribute("accept") || ""; field.attached = el.files?.length ? el.files[0].name : ""; }
      else field.value = typeof el.value === "string" ? el.value.slice(0, 120) : "";
      out.push(field);
    }
    return { title: document.title, url: location.href, fields: out.slice(0, 80), page: pageSignals() };
  }

  // What kind of page this is: a sign-in or sign-up page asks for a password;
  // a CAPTCHA needs the person. Muse hands both to the user.
  const CAPTCHA = /recaptcha|hcaptcha|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha|captcha/i;
  function pageSignals() {
    const passwords = [...document.querySelectorAll("input[type=password]")].filter(visible).length;
    const captcha = [...document.querySelectorAll("iframe")].some(f => CAPTCHA.test(f.src || "") && visible(f))
      || [...document.querySelectorAll(".g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey]")].some(visible);
    const text = (document.body?.innerText || "").slice(0, 4000);
    return {
      password_fields: passwords,
      captcha,
      sign_up: passwords > 1 || /\b(?:create (?:an |your )?account|sign up|register|new user)\b/i.test(text),
      sign_in: passwords > 0 && /\b(?:sign in|log ?in|forgot (?:your )?password)\b/i.test(text)
    };
  }

  // Put a file into a file input, the way a person choosing one would.
  function upload({ selector, name, mime, base64 }) {
    const el = document.querySelector(String(selector || ""));
    if (!el || (el.getAttribute("type") || "").toLowerCase() !== "file") throw new Error(`No file upload field matches ${selector}`);
    const bin = atob(String(base64 || "")), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const file = new File([bytes], String(name || "Resume.pdf"), { type: String(mime || "application/pdf") });
    const dt = new DataTransfer(); dt.items.add(file);
    el.files = dt.files;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { attached: file.name, bytes: file.size, url: location.href };
  }

  function fill(list) {
    if (!Array.isArray(list) || !list.length) throw new Error("No form fields were provided.");
    const filled = [], skipped = [];
    for (const field of list) {
      const el = document.querySelector(String(field.selector || ""));
      if (!el) throw new Error(`No field matches ${field.selector}`);
      if (isSensitive(el)) { skipped.push(String(field.selector)); continue; }
      const type = (el.getAttribute("type") || el.tagName).toLowerCase();
      if (type === "checkbox" || type === "radio") {
        el.checked = field.value === true || /^(true|yes|on|1|checked)$/i.test(String(field.value ?? ""));
        el.dispatchEvent(new Event("input", { bubbles: true }));
      } else if (el.tagName.toLowerCase() === "select") {
        const want = String(field.value ?? "");
        const opt = [...el.options].find(o => o.value === want || o.text.trim().toLowerCase() === want.toLowerCase());
        el.value = opt ? opt.value : want;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      } else {
        if (!("value" in el)) throw new Error(`No editable field matches ${field.selector}`);
        el.focus(); el.value = String(field.value ?? "");
        el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(field.value ?? "") }));
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      filled.push(String(field.selector));
    }
    return { filled, skipped, url: location.href };
  }

  function click(selector) {
    const element = document.querySelector(String(selector || ""));
    if (!element) throw new Error(`No element matches ${selector}`);
    element.click(); return { clicked: String(selector), url: location.href };
  }

  // background.js calls these with chrome.scripting.executeScript in every
  // frame of the tab, so forms embedded from Greenhouse, Lever, Ashby and the
  // like are found too.
  globalThis.__miniMuse = { snapshot, fields, fill, click, describe, upload };
})();
