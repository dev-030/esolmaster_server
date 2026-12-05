export type ProofreadCorrection = { wrong: string; right: string };

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseCorrections(value: unknown): ProofreadCorrection[] {
  return String(value ?? '')
    .split(/\r?\n/)
    .map((line) => {
      const [wrongRaw, ...rest] = line.split('->');
      return {
        wrong: wrongRaw.trim(),
        right: rest.join('->').trim(),
      };
    })
    .filter((correction) => correction.wrong && correction.right);
}

// Exact (case-sensitive) match not touching other letters or digits, so "london -> London" and "come. -> come?" work.
const appears = (text: string, phrase: string) =>
  new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(phrase)}(?![A-Za-z0-9])`).test(text);

export function proofreadResults(value: unknown, learnerText: string) {
  const corrections = parseCorrections(value);
  const text = String(learnerText ?? '');

  const results = corrections.map(
    ({ wrong, right }) => appears(text, right) && !appears(text, wrong),
  );

  return {
    total: corrections.length,
    fixed: results.filter(Boolean).length,
    results,
  };
}
