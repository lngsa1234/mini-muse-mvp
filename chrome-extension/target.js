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

  // A react-select style dropdown (Greenhouse's newer boards, Ashby, many
  // others): a combobox input inside a "…__control" box, whose choices only
  // exist while its menu is open.
  const dropdownBox = el => (typeof el.closest === "function" && el.closest('[class*="select__control"], [class*="-control"], [class*="__control"]')) || null;
  const isDropdown = el => el.getAttribute("role") === "combobox" && !!dropdownBox(el);
  const shownChoice = el => {
    const box = dropdownBox(el);
    return box ? [...box.querySelectorAll('[class*="single-value"], [class*="singleValue"], [class*="multi-value__label"], [class*="multiValueLabel"]')].map(x => x.textContent.trim()).filter(Boolean).join(", ") : "";
  };
  // react-select's hidden "required" twin: an unlabeled input that only exists
  // so the browser blocks Submit while nothing is picked. Not a field itself,
  // but it tells us the dropdown before it is required.
  const isTwin = el => el.getAttribute("aria-hidden") === "true" && el.tabIndex === -1;
  const hasTwin = el => { const box = dropdownBox(el); const wrap = box?.parentElement; return !!wrap && [...wrap.querySelectorAll("input")].some(i => i !== el && isTwin(i) && i.required); };
  const isRequired = el => !!el.required || el.getAttribute("aria-required") === "true" || (isDropdown(el) && hasTwin(el));

  // Open a dropdown's menu, the way a person pressing ↓ would, and return its
  // option elements. The caller closes it with closeMenu.
  const OPTION = '[role="option"], [id*="-option-"], [class*="__option"]';
  async function openMenu(el) {
    el.focus();
    const key = { key: "ArrowDown", code: "ArrowDown", keyCode: 40, which: 40, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent("keydown", key));
    const start = Date.now(); let clicked = false;
    for (;;) {
      const list = (el.getAttribute("aria-controls") && document.getElementById(el.getAttribute("aria-controls"))) || dropdownBox(el)?.parentElement;
      const opts = list ? [...list.querySelectorAll(OPTION)].filter(o => o.innerText?.trim()) : [];
      if (opts.length) return opts;
      if (!clicked && Date.now() - start >= 100) { clicked = true; press(dropdownBox(el) || el); }  // some only open on a click
      // Looked at after every wait, the last one too: a slowed tick outlasts the limit.
      if (Date.now() - start > (document.hidden ? 2500 : 700)) return [];
      await sleep(50);
    }
  }
  function closeMenu(el) {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true }));
    el.blur();
  }
  const optionText = o => o.innerText.trim().replace(/\s+/g, " ").slice(0, 120);
  // Choices of each dropdown, read once per page (opening menus on every read
  // would flicker the form); kept across re-injections of this script.
  const known = globalThis.__miniMuseOptions || (globalThis.__miniMuseOptions = new Map());
  const optionsKey = el => `${location.pathname}#${uniqueSelector(el)}`;
  async function dropdownOptions(el) {
    const k = optionsKey(el);
    if (known.has(k)) return known.get(k);
    const opts = await openMenu(el);
    const list = opts.map(o => ({ value: optionText(o), label: optionText(o) })).slice(0, 50);
    closeMenu(el);
    await sleep(30);
    // A search box (no options until typed into) is remembered as such too.
    known.set(k, list.filter(o => !/^no options/i.test(o.label)));
    return known.get(k);
  }

  async function fields() {
    const skip = new Set(["hidden", "submit", "button", "image", "reset"]);
    const out = [];
    for (const el of document.querySelectorAll("input, textarea, select")) {
      const type = (el.getAttribute("type") || el.tagName).toLowerCase();
      if (skip.has(type) || (type !== "file" && !visible(el)) || isTwin(el)) continue;
      const field = { selector: uniqueSelector(el), label: labelFor(el).replace(/\s*\*\s*$/, ""), type, required: isRequired(el) || /\*\s*$/.test(labelFor(el)) };
      if (isSensitive(el)) { field.sensitive = true; out.push(field); continue; }
      if (isAutocomplete(el)) field.autocomplete = "type, then pick from the suggestions (browser_fill does both)";
      // A dropdown's selected value too: without it every dropdown looked empty, so
      // Toast's Yes/No/I agree were reported as "didn't keep" and Submit was refused.
      if (el.tagName.toLowerCase() === "select") {
        field.options = [...el.options].map(o => ({ value: o.value, label: o.text.trim() })).slice(0, 50);
        field.value = el.value;
        field.selected = el.options[el.selectedIndex]?.text?.trim() || "";
      }
      else if (type === "checkbox" || type === "radio") field.checked = el.checked;
      else if (type === "file") { field.note = "file upload: attach the résumé with browser_attach_resume"; field.accept = el.getAttribute("accept") || ""; field.attached = el.files?.length ? el.files[0].name : ""; }
      else {
        field.value = typeof el.value === "string" ? el.value.slice(0, 120) : "";
        // A react-select dropdown empties its input once an option is picked and
        // shows the choice beside it: read that, or every pick looked "not kept"
        // (Dec 15, Conviva).
        if (!field.value) { const shown = shownChoice(el); if (shown) { field.value = shown.slice(0, 120); field.selected = shown.slice(0, 120); } }
        // Its choices, so Muse picks an exact one ("I acknowledge…", "Decline
        // To Self Identify") instead of guessing. A search box (location) has
        // none until something is typed: it stays a type-and-pick field.
        if (isDropdown(el)) {
          const options = await dropdownOptions(el).catch(() => []);
          if (options.length) { field.options = options; field.autocomplete = "dropdown: pass one option's label"; }
        }
      }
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

  // Set a value the way typing does, so React/Vue forms (new Greenhouse,
  // Ashby, Workday) see it: their inputs ignore a plain el.value = …
  function setNative(el, value) {
    const ctor = { TEXTAREA: globalThis.HTMLTextAreaElement, SELECT: globalThis.HTMLSelectElement }[el.tagName] || globalThis.HTMLInputElement;
    const setter = ctor && el instanceof ctor ? Object.getOwnPropertyDescriptor(ctor.prototype, "value")?.set : null;
    if (setter) setter.call(el, value); else el.value = value;
  }
  const truthy = v => v === true || /^(true|yes|on|1|checked|agree|i agree|accept|acknowledged?)$/i.test(String(v ?? "").trim());

  // Type-and-pick fields: a location or school box whose value only counts
  // once a suggestion is picked (Google Places, react-select, Workday prompts).
  const isAutocomplete = el => el.getAttribute("role") === "combobox" || !!el.getAttribute("aria-autocomplete") || el.hasAttribute("list")
    || /\bpac-target-input\b/.test(el.className || "") || /select__input|autocomplete|typeahead/i.test(`${el.className} ${el.id}`);
  const tokens = s => String(s || "").toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 1);
  const OPTIONS = '[role="option"], .pac-item, [id*="-option-"], [data-automation-id="promptOption"], .select__option, li[data-value]';
  // Chrome runs a background tab's timers about once a second, or once a minute
  // after a while: a 2 second wait counted in 100ms steps took 20 and more, and
  // one location box held up a whole form (Samsara, Dec 23). The extension's
  // worker isn't slowed, so it keeps time while the tab is hidden.
  const sleep = ms => new Promise(r => {
    setTimeout(r, ms);
    if (document.hidden) try { globalThis.chrome?.runtime?.sendMessage?.({ type: "mini-muse:sleep", ms })?.then?.(r, () => {}); } catch {}
  });
  const press = el => { for (const type of ["mousedown", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })); };
  function typeInto(el, value) {
    el.focus();
    setNative(el, value);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: String(value).slice(-1) || "a" }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: String(value).slice(-1) || "a" }));
  }
  // Type, wait for the suggestions, click the one that best matches. Tries the
  // whole value, then just the part before the first comma ("Bloomfield Hills").
  async function pickSuggestion(el, value) {
    const tries = [...new Set([value, String(value).split(",")[0].trim()].filter(Boolean))];
    // Only this field's suggestions: the list it controls (aria-controls/owns),
    // else ones that appeared after typing. Another box's leftover list is ignored.
    const scope = () => { const id = el.getAttribute("aria-controls") || el.getAttribute("aria-owns"); return (id && document.getElementById(id)) || document; };
    for (const text of tries) {
      const before = new Set(scope().querySelectorAll(OPTIONS));
      typeInto(el, text);
      const want = tokens(value);
      // By the clock, not by steps. The site's own lookup is slowed too when hidden.
      const until = Date.now() + (document.hidden ? 4000 : 2000);
      while (Date.now() < until) {
        await sleep(100);
        const options = [...scope().querySelectorAll(OPTIONS)].filter(o => !before.has(o) && visible(o) && o.innerText?.trim());
        if (!options.length) continue;
        const score = o => { const have = new Set(tokens(o.innerText)); return want.filter(w => have.has(w)).length; };
        const best = options.map(o => [score(o), o]).sort((a, b) => b[0] - a[0])[0];
        if (best[0] > 0) { press(best[1]); await sleep(150); return best[1].innerText.trim().replace(/\s+/g, " ").slice(0, 80); }
        break;  // suggestions, but none match: try the shorter text
      }
    }
    return "";
  }

  // The option that answers `value`: the same label, else one that starts with
  // it ("United States" → "United States +1", "Decline" → "Decline To Self
  // Identify"), else the one sharing the most words. Never a weak guess.
  function bestOption(opts, value) {
    const norm = s => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
    const want = norm(value);
    const exact = opts.find(o => norm(optionText(o)) === want);
    if (exact) return exact;
    const starts = opts.filter(o => norm(optionText(o)).startsWith(want));
    if (starts.length === 1) return starts[0];
    const w = tokens(value);
    if (!w.length) return null;
    const scored = opts.map(o => { const have = new Set(tokens(optionText(o))); return [w.filter(x => have.has(x)).length / w.length, o]; }).sort((a, b) => b[0] - a[0]);
    return scored[0] && scored[0][0] >= 0.6 && (!scored[1] || scored[1][0] < scored[0][0]) ? scored[0][1] : null;
  }
  // A dropdown: open it, click the matching option. Search-style ones (an
  // async location box) have no options until typed into: type then.
  async function pickOption(el, value) {
    const opts = await openMenu(el);
    const real = opts.filter(o => !/^no options/i.test(optionText(o)));
    if (real.length) {
      known.set(optionsKey(el), real.map(o => ({ value: optionText(o), label: optionText(o) })).slice(0, 50));
      const hit = bestOption(real, value);
      if (hit) { const text = optionText(hit); press(hit); await sleep(150); return shownChoice(el) || text; }
      closeMenu(el);
      // Not among the first options shown: maybe a long list that filters as you type.
      if (real.length < 8) return "";
    } else closeMenu(el);
    return pickSuggestion(el, value);
  }

  // One field that can't be filled doesn't stop the rest: it's reported in
  // `failed` with the reason, and every other field is still filled.
  async function fill(list) {
    if (!Array.isArray(list) || !list.length) throw new Error("No form fields were provided.");
    const filled = [], skipped = [], failed = [], picked = {};
    // Type-and-pick boxes last: one that hangs holds up nothing else.
    const slow = f => { try { const el = document.querySelector(String(f.selector || "")); return !!el && el.tagName !== "SELECT" && isAutocomplete(el) && !known.get(optionsKey(el))?.length; } catch { return false; } };
    for (const field of [...list.filter(f => !slow(f)), ...list.filter(slow)]) {
      const selector = String(field.selector || "");
      try {
        const el = document.querySelector(selector);
        if (!el) throw new Error("no field matches this selector");
        if (isSensitive(el)) { skipped.push(selector); continue; }
        const type = (el.getAttribute("type") || el.tagName).toLowerCase();
        if (type === "file") throw new Error("file field: use browser_attach_resume");
        if (type === "checkbox" || type === "radio") {
          // Click like a person, so custom checkboxes (an agreement, a consent) register.
          const want = type === "radio" ? true : truthy(field.value);
          if (el.checked !== want) el.click();
          if (el.checked !== want) { el.checked = want; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); }
          if (el.checked !== want) throw new Error("the checkbox didn't change");
        } else if (el.tagName === "SELECT") {
          const want = String(field.value ?? "").trim().toLowerCase();
          const opts = [...el.options];
          const opt = opts.find(o => o.value.toLowerCase() === want || o.text.trim().toLowerCase() === want)
            || opts.find(o => want && o.text.trim().toLowerCase().startsWith(want))
            || opts.find(o => want && o.value && o.text.trim().toLowerCase().includes(want));
          if (!opt) throw new Error(`no option matches “${field.value}” (options: ${opts.map(o => o.text.trim()).filter(Boolean).slice(0, 12).join(", ")})`);
          setNative(el, opt.value);
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          if (!("value" in el)) throw new Error("not an editable field");
          const value = String(field.value ?? "");
          if (isDropdown(el) && value) {
            const choice = await pickOption(el, value);
            if (choice) picked[selector] = choice;
            else {
              const options = known.get(optionsKey(el)) || [];
              throw new Error(`no option matches “${value}”${options.length ? ` (options: ${options.map(o => o.label).slice(0, 12).join("; ")})` : ""}`);
            }
          } else if (isAutocomplete(el)) {
            const choice = await pickSuggestion(el, value);
            if (choice) picked[selector] = choice;
            else throw new Error(`typed “${value}” but no suggestion matched; the site may need one picked from its list`);
          } else {
            typeInto(el, value);
            el.dispatchEvent(new Event("change", { bubbles: true }));
            el.dispatchEvent(new Event("blur", { bubbles: true }));
          }
        }
        filled.push(selector);
      } catch (e) { failed.push({ selector, error: e?.message || String(e) }); }
    }
    return { filled, skipped, failed, picked, url: location.href };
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
