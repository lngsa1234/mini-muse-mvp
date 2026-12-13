// Word matching that understands accents. JavaScript's \b treats "é" as a
// non-letter, so /\brésumé\b/ never matches "résumé" (it silently skipped every
// accented résumé check until Dec 13). These use Unicode letter boundaries.
const L = "[\\p{L}\\p{N}]";
export const wordRe = (alternatives, flags = "i") => new RegExp(`(?<!${L})(?:${alternatives})(?!${L})`, flags.includes("u") ? flags : flags + "u");

// "résumé", "resume", "résumés", "CV", "cover letter" as a whole word.
export const RESUME_WORD = wordRe("r[ée]sum[ée]s?|cv|curriculum vitae");
export const RESUME_OR_LETTER = wordRe("r[ée]sum[ée]s?|cv|curriculum vitae|cover letters?");
