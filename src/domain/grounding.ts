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
    for (const n of numbersIn(value)) into.push(...n.readings.map((r) => r.value));
  else if (Array.isArray(value)) for (const v of value) collectFacts(v, into);
  else if (value !== null && typeof value === 'object')
    for (const v of Object.values(value)) collectFacts(v, into);
  return into;
}

export interface FoundNumber {
  token: string;
  /** One reading per plausible notation: "1,234" is 1234 in English and 1.234 in Turkish. */
  readings: Candidate[];
}

/**
 * Numbers in free text, with their notation readings and any scale word ("233 bin", "1.2 million", "36K").
 * Identifier-like tokens (dates, times, case ids, SKUs: "2026-12-12", "#35", "RIM-26") are not amounts and are skipped.
 */
export function numbersIn(text: string): FoundNumber[] {
  const out: FoundNumber[] = [];
  const tokens = text.split(/\s+/);
  tokens.forEach((raw, i) => {
    const trimmed = raw.replace(/^[*_`"'(\[{~≈]+|[*_`"')\]},.;:!?]+$/gu, '');
    if (!/\d/.test(trimmed) || /[#:/]|\d-\d|\p{L}[-_]?\d/u.test(trimmed)) return;
    const token = trimmed.replace(/^[^\d-]+/u, '').replace(/%$/, '');
    const match = /^(-?\d[\d.,]*)(\p{L}+)?$/u.exec(token);
    if (!match) return;
    const [, digits, attached] = match as unknown as [string, string, string | undefined];
    const next = (tokens[i + 1] ?? '').replace(/[^\p{L}]/gu, '').toLocaleLowerCase('tr');
    const word = attached ?? (next in SUFFIX ? next : undefined);
    const scale = word === undefined ? 1 : SUFFIX[word.toLocaleLowerCase('tr')];
    if (scale === undefined) return; // "3x", "12th" and other unit-like tokens
    const readings = interpretations(digits).map((r) => ({
      value: r.value * scale,
      tolerance: 0.5 * 10 ** -r.decimals * scale,
    }));
    if (readings.length > 0) out.push({ token: trimmed, readings });
  });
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
  for (const n of numbersIn(question)) facts.push(...n.readings.map((r) => r.value));
  const known = facts.map((f) => Math.abs(f));
  const ungrounded: string[] = [];
  let checked = 0;
  for (const { token, readings } of numbersIn(answer)) {
    const structural = readings.every(
      (r) => Number.isInteger(r.value) && Math.abs(r.value) <= STRUCTURAL_MAX,
    );
    if (structural) continue;
    checked += 1;
    // sign-insensitive: "-62,500.92 unmatched" and "62,500.92 short" state the same fact
    const ok = readings.some((r) =>
      known.some((k) => Math.abs(k - Math.abs(r.value)) <= r.tolerance + 1e-9),
    );
    if (!ok) ungrounded.push(token);
  }
  return { grounded: ungrounded.length === 0, checked, ungrounded };
}
