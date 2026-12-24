/*
 * Questions Muse never answers for the user with a guess: legal, medical and
 * personal facts. They're filled from what the user said, or asked.
 */

// Where they live, too: "48302" was drafted from the city (Samsara, Dec 23).
export const NEVER_GUESS = /\b(?:zip|postal) ?codes?\b|\bpostcode\b|(?:street|home|mailing|residential|current) address|address line|authori[sz]|\bsponsor|\bvisa\b|immigration|\bcitizen|right to work|eligib\w* to work|clearance|convict|criminal|felon|misdemean|background check|drug (?:test|screen)|disabilit|veteran|\bgender\b|\brace\b|ethnic|sexual|pronoun|date of birth|birth ?date|\b(?:18|21) years\b|(?:at least|over) (?:18|21)|(?:current|previous|last) (?:base )?(?:salary|compensation|pay)|salary history|non-?compete|restrictive covenant|\brelatives?\b|family member|conflict of interest|social security|\bssn\b|passport|licen[sc]e number|government official|export control|signature|\bcertify\b|\battest|references?\b/i;
