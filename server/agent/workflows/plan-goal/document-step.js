/*
 * "I finished my résumé" on a goal's document step: look in the Library, and
 * mark the step done only when the document is there.
 */
export async function checkDocumentStep(docCheck, tool) {
  const result = await tool("docs_search").execute({ query: "résumé resume cover letter CV" });
  const matches = Array.isArray(result) ? result : [];
  let marked = false;
  if (matches.length && tool("update_step")) {
    await tool("update_step").execute({ goal_id: docCheck.goal.id, step: docCheck.index + 1, status: "done", evidence: "docs_search" });
    marked = true;
  }
  return documentCompletionReply({ ...docCheck, matches, marked });
}

function documentCompletionReply(v) {
  const step = v.step.text;
  if (v.marked) return `I checked your Library, found ${v.matches.map(m => m.title).join(", ")}, and marked “${step}” done based on that document.`;
  if (v.matches.length) return `I checked your Library and found ${v.matches.map(m => m.title).join(", ")}. I did not skip or mark “${step}” done: please click that goal step to record work you completed yourself.`;
  return `I checked your Library but could not find a résumé or cover letter to verify “${step}.” Please add the document to the Library, or click the goal step yourself if you completed it outside Mini Muse.`;
}
