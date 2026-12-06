/**
 * Official combined-statement PDF for each ingested NEERC year, hosted
 * directly on neerc.ifmo.ru (the same host gymData's sourceUrl already
 * points at for test archives) - confirmed publicly reachable with no
 * auth, no X-Frame-Options/CSP blocking iframe embedding, and CORS wide
 * open. One booklet per year covering every problem, not split per
 * problem - there's no per-year naming convention (filenames vary:
 * "problems.pdf", "statements.pdf", "statement.pdf"), so these are
 * hand-verified per year rather than derived from a pattern.
 */
export const NEERC_STATEMENT_PDFS = {
  'neerc-2010': 'https://neerc.ifmo.ru/archive/2010/neerc-2010-problems.pdf',
  'neerc-2012': 'https://neerc.ifmo.ru/archive/2012/problems.pdf',
  'neerc-2014': 'https://neerc.ifmo.ru/archive/2014/neerc-2014-statements.pdf',
  'neerc-2016': 'https://neerc.ifmo.ru/archive/2016/neerc-2016-statement.pdf',
  'neerc-2017': 'https://neerc.ifmo.ru/archive/2017/neerc-2017-statement.pdf',
};

/**
 * Every ingested gym problem id is "<idPrefix>-<letter>-<slug>" and every
 * idPrefix in use so far is "neerc-<year>" (see scripts/neercYears.json) -
 * matching that prefix directly off the id is more robust than parsing the
 * free-text contestName field.
 */
export function getStatementPdfUrl(gymId) {
  const match = /^(neerc-\d{4})-/.exec(gymId ?? '');
  return match ? NEERC_STATEMENT_PDFS[match[1]] ?? null : null;
}
