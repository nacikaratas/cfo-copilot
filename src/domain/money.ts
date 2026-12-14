import { ValidationError } from './errors';

/** Decimal amounts are carried as fixed-point bigints with 4 decimals (the ledger's NUMERIC(20,4)). */
const SCALE = 4;
const FACTOR = 10n ** BigInt(SCALE);
const DECIMAL = /^(-)?(\d+)(?:\.(\d+))?$/;

export class Decimal {
  private constructor(readonly units: bigint) {}

  static zero(): Decimal {
    return new Decimal(0n);
  }

  /** Accepts "1500", "-12.5", "48000.0000" and finite JS numbers (APIs that serialise floats). */
  static of(value: string | number): Decimal {
    const text = typeof value === 'number' ? numberToText(value) : value.trim();
    const match = DECIMAL.exec(text);
    if (!match) throw new ValidationError(`not a decimal amount: "${String(value)}"`);
    const [, sign, whole, fraction = ''] = match;
    // Round half away from zero at the 4th decimal (upstream floats may carry more digits).
    const padded = (fraction + '0'.repeat(SCALE + 1)).slice(0, SCALE + 1);
    let units = BigInt(whole as string) * FACTOR + BigInt(padded.slice(0, SCALE));
    if (Number(padded[SCALE]) >= 5) units += 1n;
    return new Decimal(sign ? -units : units);
  }

  static fromMinor(minor: number, decimals = 2): Decimal {
    if (!Number.isSafeInteger(minor))
      throw new ValidationError(`not an integer minor amount: ${minor}`);
    return new Decimal(BigInt(minor) * 10n ** BigInt(SCALE - decimals));
  }

  static sum(values: Decimal[]): Decimal {
    return values.reduce((acc, v) => acc.add(v), Decimal.zero());
  }

  add(other: Decimal): Decimal {
    return new Decimal(this.units + other.units);
  }

  subtract(other: Decimal): Decimal {
    return new Decimal(this.units - other.units);
  }

  negate(): Decimal {
    return new Decimal(-this.units);
  }

  isNegative(): boolean {
    return this.units < 0n;
  }

  isZero(): boolean {
    return this.units === 0n;
  }

  compare(other: Decimal): number {
    return this.units === other.units ? 0 : this.units < other.units ? -1 : 1;
  }

  /** Rounded to 2 decimals, half away from zero: the precision every answer and grounding check uses. */
  toFixed2(): string {
    const negative = this.units < 0n;
    const abs = negative ? -this.units : this.units;
    const cents = (abs + 50n) / 100n;
    const text = `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
    return negative && cents !== 0n ? `-${text}` : text;
  }

  toString(): string {
    const negative = this.units < 0n;
    const abs = negative ? -this.units : this.units;
    const text = `${abs / FACTOR}.${(abs % FACTOR).toString().padStart(SCALE, '0')}`;
    return negative ? `-${text}` : text;
  }

  toNumber(): number {
    return Number(this.toFixed2());
  }
}

function numberToText(value: number): string {
  if (!Number.isFinite(value)) throw new ValidationError(`not a finite amount: ${value}`);
  // toFixed avoids exponent notation (1e-7) and keeps one guard digit for rounding.
  return value.toFixed(SCALE + 1);
}

export type Lang = 'en' | 'tr';

/** 1234567.5 -> "1,234,567.50" (en) or "1.234.567,50" (tr). */
export function formatAmount(value: Decimal, lang: Lang): string {
  const [whole, fraction] = value.toFixed2().split('.') as [string, string];
  const negative = whole.startsWith('-');
  const digits = negative ? whole.slice(1) : whole;
  const group = lang === 'tr' ? '.' : ',';
  const decimal = lang === 'tr' ? ',' : '.';
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return `${negative ? '-' : ''}${grouped}${decimal}${fraction}`;
}

export function formatMoney(value: Decimal, currency: string, lang: Lang): string {
  return `${formatAmount(value, lang)} ${currency}`;
}
