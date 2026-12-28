// A job application built from web components, the way SmartRecruiters builds its
// forms (structure read from a live one on Dec 28; company and wording made up).
// Everything a person fills in sits in shadow roots:
//   - the Submit button's words are in the page, its <button> is in the shadow root
//   - City's suggestions are in another shadow root than its input
//   - both résumé drop zones are only called "Choose a file or drop it here"
//   - another extension's panel adds its own "Resume" button and search box
export const webComponentForm = `<!doctype html><title>Easy apply - Technical Product Manager - Harbor Lane Systems</title>
<body><main>
  <h1>Technical Product Manager</h1>
  <oc-apply><x-title>Easy Apply</x-title><div><x-dropzone></x-dropzone></div><button type="button">Apply With Indeed</button></oc-apply>
  <oc-personal><x-title>Personal information</x-title>
    <button type="button">Upload profile image</button>
    <input type="file" name="file-upload-1" accept=".bmp,.gif,.jpeg,.jpg,.png,.webp" aria-label="Upload profile image" style="display:none">
    <x-input id="first-name-input" label="First name" required></x-input>
    <x-input id="last-name-input" label="Last name" required></x-input>
    <x-input id="email-input" label="Email" type="email" required></x-input>
    <x-input id="confirm-email-input" label="Confirm your email" type="email" required></x-input>
    <x-city id="city-1"></x-city>
    <x-input id="phone-1" label="Phone number" type="tel"></x-input>
  </oc-personal>
  <oc-profiles><x-title>Your Profiles</x-title><x-input id="linkedin-input" label="LinkedIn"></x-input></oc-profiles>
  <oc-resume><x-title>Resume</x-title><div><x-dropzone></x-dropzone></div></oc-resume>
  <x-check id="noPolicy"><span slot="content">Your application will trigger some processing of your personal data. See the privacy notice.</span></x-check>
  <x-button id="send">Submit</x-button>
</main><plasmo-csui id="jobright-helper-plugin"></plasmo-csui>
<script>
  window.log = { typed: {}, clicked: [] };
  const define = (name, build) => customElements.define(name, class extends HTMLElement { connectedCallback() { if (!this.shadowRoot) build(this, this.attachShadow({ mode: "open" })); } });
  define("x-title", (host, root) => { root.innerHTML = "<h3><slot></slot></h3>"; });
  define("x-input", (host, root) => {
    const req = host.hasAttribute("required");
    root.innerHTML = '<label for="' + host.id + '"><span>' + host.getAttribute("label") + (req ? "*" : "") + '</span></label><input id="' + host.id + '" type="' + (host.getAttribute("type") || "text") + '" aria-required="' + req + '">';
    root.querySelector("input").addEventListener("input", e => { window.log.typed[host.id] = e.target.value; });
  });
  let drops = 0;
  define("x-dropzone", (host, root) => {
    const id = "dropzone-file-input-" + (++drops);
    root.innerHTML = '<label for="' + id + '">Choose a file or drop it here</label><input type="file" id="' + id + '" accept=".doc, .docx, .pdf, .txt" style="opacity:0"><small>10MB size limit</small><ul></ul>';
    // Takes the file and empties its input, as real drop zones do.
    root.querySelector("input").addEventListener("change", e => { const f = e.target.files[0]; if (!f) return; root.querySelector("ul").innerHTML = "<li>" + f.name + "</li>"; e.target.value = ""; });
  });
  define("x-option", (host, root) => { root.innerHTML = '<div role="option"><slot></slot></div>'; });
  define("x-city", (host, root) => {
    root.innerHTML = '<x-field></x-field><div id="menu-city" role="listbox"></div>';
    const inner = root.querySelector("x-field").attachShadow({ mode: "open" }), menu = root.querySelector("#menu-city");
    inner.innerHTML = '<label for="city">City</label><input id="city" role="combobox" aria-autocomplete="list" aria-controls="menu-city">';
    const input = inner.querySelector("input");
    input.addEventListener("input", () => setTimeout(() => {
      menu.innerHTML = "";
      for (const t of ["Bloomfield, NJ, United States", "Bloomfield Hills, MI, United States"].filter(t => t.toLowerCase().includes(input.value.split(",")[0].toLowerCase()))) {
        const o = document.createElement("x-option"); o.textContent = t; menu.append(o);
        o.addEventListener("click", () => { input.value = t; menu.innerHTML = ""; window.log.city = t; });
      }
    }, 100));
  });
  define("x-check", (host, root) => { root.innerHTML = '<input type="checkbox" id="c" aria-required="true" aria-labelledby="c-label"><label id="c-label" for="c"><slot name="content"></slot>*</label>'; });
  define("x-button", (host, root) => {
    root.innerHTML = '<button type="button"><slot></slot></button><p role="alert"></p>';
    root.querySelector("button").addEventListener("click", () => {
      window.log.clicked.push(host.textContent);
      const first = document.querySelector("#first-name-input").shadowRoot.querySelector("input");
      if (!first.value) { first.setAttribute("aria-invalid", "true"); root.querySelector("p").textContent = "First name is required"; }
    });
  });
  document.querySelector("plasmo-csui").attachShadow({ mode: "open" }).innerHTML = '<button>Submit with Jobright</button><button>Resume</button><input aria-label="Search your resumes">';
</script></body>`;
