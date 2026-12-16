// A Greenhouse-style application form built with the real react-select, the
// way job-boards.greenhouse.io renders its newer forms (classNamePrefix "select",
// required dropdowns, an async location box).
import React from "react";
import { createRoot } from "react-dom/client";
import Select from "react-select";
import AsyncSelect from "react-select/async";

const yesNo = [{ value: 1, label: "Yes" }, { value: 0, label: "No" }];
const Q = ({ id, label, required, options, async }) => (
  <div className="field-wrapper">
    <label id={`${id}-label`} htmlFor={id} className="label">{label}{required ? <span aria-hidden="true">*</span> : null}</label>
    {async
      ? <AsyncSelect inputId={id} classNamePrefix="select" required={required} aria-labelledby={`${id}-label`}
          loadOptions={text => new Promise(r => setTimeout(() => r(text.length < 2 ? [] : [
            { value: "bh", label: "Bloomfield Hills, Michigan, United States" },
            { value: "bt", label: "Bloomfield Township, Michigan, United States" },
            { value: "nj", label: "Bloomfield, New Jersey, United States" }
          ].filter(o => o.label.toLowerCase().includes(text.toLowerCase().split(",")[0].trim()))), 300))} />
      : <Select inputId={id} classNamePrefix="select" required={required} options={options} aria-labelledby={`${id}-label`} />}
  </div>
);

function App() {
  return (
    <form id="application-form" onSubmit={e => e.preventDefault()}>
      <div className="field-wrapper"><label htmlFor="first_name">First Name<span>*</span></label><input id="first_name" type="text" aria-required="true" /></div>
      <div className="field-wrapper"><label htmlFor="email">Email<span>*</span></label><input id="email" type="text" aria-required="true" /></div>
      <Q id="country" label="Country" required options={[{ value: "ca", label: "Canada +1" }, { value: "us", label: "United States +1" }, { value: "uk", label: "United Kingdom +44" }]} />
      <Q id="candidate-location" label="Location (City)" required async />
      <div className="field-wrapper"><label htmlFor="question_1">LinkedIn Profile</label><input id="question_1" type="text" /></div>
      <Q id="question_2" label="Are you legally authorized to work in the country this job is located in?" required options={yesNo} />
      <Q id="question_3" label="Will you now or in the future require sponsorship?" required options={yesNo} />
      <Q id="question_4" label="Please review the following:" required options={[{ value: 1, label: "I have read and acknowledge the Candidate Privacy Notice" }]} />
      <Q id="question_5" label="This role requires working on-site in our Foster City, CA office 5 days a week. Can you work on-site regularly?" required options={yesNo} />
      <Q id="question_6" label="What is your desired salary range?" required options={[{ value: 1, label: "$150k-$200k" }, { value: 2, label: "$200k-$250k" }, { value: 3, label: "$250k+" }]} />
      <Q id="gender" label="Gender" options={[{ value: 1, label: "Male" }, { value: 2, label: "Female" }, { value: 3, label: "Decline To Self Identify" }]} />
      <Q id="veteran_status" label="Veteran Status" options={[{ value: 1, label: "I am a veteran" }, { value: 2, label: "I am not a protected veteran" }, { value: 3, label: "I don't wish to answer" }]} />
      <button type="submit">Submit application</button>
    </form>
  );
}
createRoot(document.getElementById("root")).render(<App />);
