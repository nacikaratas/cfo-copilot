import { Decimal, formatAmount, formatMoney } from '../../src/domain/money';
import { ValidationError } from '../../src/domain/errors';

describe('Decimal (4-decimal fixed point, like the ledger NUMERIC(20,4))', () => {
  it('parses strings and floats exactly where floats would drift', () => {
    expect(Decimal.of('0.1').add(Decimal.of('0.2')).toString()).toBe('0.3000');
    expect(Decimal.of(0.1).add(Decimal.of(0.2)).toFixed2()).toBe('0.30');
    expect(Decimal.of('-12.5').toString()).toBe('-12.5000');
    expect(Decimal.of(' 48000.0000 ').toFixed2()).toBe('48000.00');
  });

  it('rounds half away from zero at the 4th decimal and at 2 decimals for display', () => {
    expect(Decimal.of('1.00005').toString()).toBe('1.0001');
    expect(Decimal.of('1.00004').toString()).toBe('1.0000');
    expect(Decimal.of('2.005').toFixed2()).toBe('2.01');
    expect(Decimal.of('-2.005').toFixed2()).toBe('-2.01');
    expect(Decimal.of('-0.001').toFixed2()).toBe('0.00');
  });

  it('converts minor units, sums, compares', () => {
    expect(Decimal.fromMinor(1_260_000).toFixed2()).toBe('12600.00');
    expect(Decimal.sum([Decimal.of('1'), Decimal.of('2.5')]).toNumber()).toBe(3.5);
    expect(Decimal.of('1').compare(Decimal.of('2'))).toBe(-1);
    expect(Decimal.of('2').compare(Decimal.of('2'))).toBe(0);
    expect(Decimal.of('3').compare(Decimal.of('2'))).toBe(1);
    expect(Decimal.of('5').subtract(Decimal.of('7')).isNegative()).toBe(true);
    expect(Decimal.of('5').negate().toFixed2()).toBe('-5.00');
    expect(Decimal.zero().isZero()).toBe(true);
  });

  it('refuses what is not an amount', () => {
    expect(() => Decimal.of('12,5')).toThrow(ValidationError);
    expect(() => Decimal.of('1e5')).toThrow(ValidationError);
    expect(() => Decimal.of(Number.NaN)).toThrow(ValidationError);
    expect(() => Decimal.fromMinor(1.5)).toThrow(ValidationError);
  });

  it('formats for English and Turkish readers', () => {
    expect(formatAmount(Decimal.of('1234567.5'), 'en')).toBe('1,234,567.50');
    expect(formatAmount(Decimal.of('1234567.5'), 'tr')).toBe('1.234.567,50');
    expect(formatAmount(Decimal.of('-62500.92'), 'tr')).toBe('-62.500,92');
    expect(formatMoney(Decimal.of('999'), 'TRY', 'en')).toBe('999.00 TRY');
  });
});
