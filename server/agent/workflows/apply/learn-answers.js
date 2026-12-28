/*
 * What the user's answers teach: saved to memory and the Application profile.
 */
import { answersToSave, learnProfile } from "../../memory/saved-answers.js";
import { expandAnswers } from "../../forms/fields.js";
import { waitingAnswer } from "../../intent/replies.js";

// Answers to Muse's application questions ("7. yes 8. yes" under its
// numbered questions) are saved to memory in code, so no later application
// asks them again (Dec 15: Conviva asked about work authorization although
// the user had answered it for Toast). Settings → Memory shows them.
export async function learnFromAnswers({ text, chatBefore, ctx }) {
  const asked = [...chatBefore].reverse().find(m => m.role === "assistant" && m.text)?.text || "";
  const lastMsg = [...chatBefore].reverse().find(m => m.role === "assistant" && m.text);
  const given = [...expandAnswers(text, asked), waitingAnswer(text, lastMsg)].filter(Boolean);
  // Work authorization, sponsorship, salary and notice period also fill a
  // blank Application profile, where the user can see and change them.
  const learned = learnProfile(given, ctx.data?.applicant);
  // "Make my salary $210k": the new figure is what every application gets.
  const pay = text.match(/\b(?:change|make|set|update|put|raise|lower)\b[^.?!]{0,30}\bsalary\b[^.?!\d$]{0,20}(\$?\d[\d,.]*\d\s*k?|\$?\d+\s*k)\b/i)?.[1];
  if (pay) learned.salary = pay.trim();
  if (Object.keys(learned).length) await ctx.setData({ applicant: { ...(ctx.data?.applicant || {}), ...learned } }).catch(() => {});
  const fresh = answersToSave(given, ctx.data?.memory || []);
  if (fresh.length) await ctx.setData({ memory: [...(ctx.data?.memory || []), ...fresh.map(fact => ({ id: "a" + Math.random().toString(36).slice(2, 10), fact, t: Date.now() }))] }).catch(() => {});
}
