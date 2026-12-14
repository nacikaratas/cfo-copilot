/**
 * Grounding check: every number in an answer must be traceable to a tool result (or the user's own question).
 * A model may phrase, round and reorder; it may not invent a figure. Answers that fail are not shown as written.
 */
export interface GroundingReport {
  grounded: boolean;
  checked: number;
  ungrounded: string[];
}

/** Small integers are structural (list positions, "top 3") rather than claims about the business. */
const STRUCTURAL_MAX = 10;
const SUFFIX: Record<string, number> = {
  k: 1e3,
  bin: 1e3,
  m: 1e6,
  mn: 1e6,
  milyon: 1e6,
  b: 1e9,
  bn: 1e9,
  milyar: 1e9,
};

interface Candidate {
  value: number;
  /** Half a unit of the last shown digit, scaled by any suffix: the rounding a reader would accept. */
  tolerance: number;
}

/** Collects every number in a tool result: JSON numbers and numbers written inside strings ("12.00% above"). */
export function collectFacts(value: unknown, into: number[] = []): number[] {
  if (typeof value === 'number' && Number.isFinite(value)) into.push(value);
  else if (typeof value === 'string')
    for (const c of numbersIn(value)) into.push(...c.map((x) => x.value));
  else if (Array.isArray(value)) for (const v of value) collectFacts(v, into);
  else if (value !== null && typeof value === 'object')
    for (const v of Object.values(value)) collectFacts(v, into);
  return into;
}

/**
 * Numbers in free text. Each token can be read in English ("1,234.5") or Turkish ("1.234,5") notation, so it yields
 * one or two candidate values. Identifier-like tokens (dates, case ids, SKUs: "2026-12-12", "NRD-2026-1207") are not
 * numbers a reader would take as amounts and are skipped.
 */
export function numbersIn(text: string): Candidate[][] {
  const out: Candidate[][] = [];
  for (const raw of text.split(/\s+/)) {
    const token = raw.replace(/^[^\d\-+]+|[^\d\p{L}]+$/gu, '').replace(/^\+/, '');
    if (token === '' || /\d-\d|[:/#]|\p{L}\d|\d\p{L}+\d/u.test(token) || /^\p{L}/u.test(token))
      continue;
    const suffixMatch = /^(-?[\d.,]+)(\p{L}+)?$/u.exec(token);
    if (!suffixMatch) continue;
    const [, digits, suffix] = suffixMatch as unknown as [string, string, string | undefined];
    const scale = suffix === undefined ? 1 : SUFFIX[suffix.toLocaleLowerCase('tr')];
    if (scale === undefined) continue; // "3x", "12th" and other unit-like tokens
    const readings = interpretations(digits)
      .map((r) => ({ value: r.value * scale, tolerance: 0.5 * 10 ** -r.decimals * scale }))
      .filter((r) => Number.isFinite(r.value));
    if (readings.length > 0) out.push(readings);
  }
  return out;
}

function interpretations(digits: string): { value: number; decimals: number }[] {
  const results: { value: number; decimals: number }[] = [];
  for (const [group, decimal] of [
    [',', '.'],
    ['.', ','],
  ] as const) {
    const parts = digits.split(decimal);
    if (parts.length > 2) continue;
    const [whole = '', fraction] = parts;
    const groups = whole.replace(/^-/, '').split(group);
    // thousands groups must be 3 digits after the first: "1,234,567" yes, "12,34" no
    if (groups.length > 1 && groups.slice(1).some((g) => g.length !== 3)) continue;
    if (fraction !== undefined && !/^\d+$/.test(fraction)) continue;
    const text = `${whole.split(group).join('')}${fraction === undefined ? '' : `.${fraction}`}`;
    const value = Number(text);
    if (!Number.isNaN(value)) results.push({ value, decimals: fraction?.length ?? 0 });
  }
  return results;
}

export function checkGrounding(
  answer: string,
  toolResults: unknown[],
  question = '',
): GroundingReport {
  const facts = collectFacts(toolResults);
  for (const c of numbersIn(question)) facts.push(...c.map((x) => x.value));
  const known = facts.flatMap((f) => [f, Math.abs(f)]);
  const ungrounded: string[] = [];
  let checked = 0;
  const tokens = answer.split(/\s+/);
  for (const token of tokens) {
    for (const readings of numbersIn(token)) {
      const structural = readings.every(
        (r) => Number.isInteger(r.value) && Math.abs(r.value) <= STRUCTURAL_MAX,
      );
      if (structural) continue;
      checked += 1;
      const ok = readings.some((r) =>
        known.some((k) => Math.abs(Math.abs(k) - Math.abs(r.value)) <= r.tolerance + 1e-9),
      );
      if (!ok) ungrounded.push(token.replace(/[*_`()]/g, ''));
    }
  }
  return { grounded: ungrounded.length === 0, checked, ungrounded };
}
