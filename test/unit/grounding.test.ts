import { checkGrounding, collectFacts, numbersIn } from '../../src/domain/grounding';

const result = {
  totalBase: '232850.50',
  accounts: [{ name: 'Cash', balance: '3200.50' }],
  marginPct: '41.7',
  reasons: ['price 12.00% above the PO (tolerance 2% or 500 minor units)'],
  openCases: 35,
};

describe('grounding check', () => {
  it('accepts figures copied from tool results in either notation', () => {
    expect(
      checkGrounding('Total cash: 232,850.50 TRY, cash desk 3,200.50', [result]).grounded,
    ).toBe(true);
    expect(
      checkGrounding('Toplam nakit **232.850,50 TRY**; kasa 3.200,50', [result]).grounded,
    ).toBe(true);
    expect(checkGrounding('35 open cases, invoice 12% over the PO', [result]).grounded).toBe(true);
  });

  it('accepts honest rounding and k/m suffixes within the shown precision', () => {
    expect(checkGrounding('about 232,851 TRY in cash', [result]).grounded).toBe(true);
    expect(checkGrounding('roughly 232.9K TRY, margin ~42%', [result]).grounded).toBe(true);
    expect(checkGrounding('yaklaşık 233 bin TRY', [result]).grounded).toBe(true);
  });

  it('rejects a number no tool returned', () => {
    const report = checkGrounding('Cash is 250,000.00 TRY and we have 36 open cases', [result]);
    expect(report.grounded).toBe(false);
    expect(report.ungrounded).toEqual(['250,000.00', '36']);
    // rounding too far is invention, not rounding
    expect(checkGrounding('about 230K TRY', [result]).grounded).toBe(false);
  });

  it('ignores identifiers, dates, list positions and numbers from the question', () => {
    const r = checkGrounding(
      '1. Invoice NRD-2026-1207 dated 2026-12-12, case #35, SKU RIM-26, 3 items',
      [result],
    );
    expect(r.grounded).toBe(true);
    expect(
      checkGrounding('You asked about 2025: nothing changed', [result], 'What changed since 2025?')
        .grounded,
    ).toBe(true);
  });

  it('collects numbers from nested JSON and from strings', () => {
    expect(collectFacts(result)).toEqual(
      expect.arrayContaining([232850.5, 3200.5, 41.7, 12, 2, 500, 35]),
    );
    expect(numbersIn('1,234 and 1.234,5').map((n) => n.readings.map((x) => x.value))).toEqual([
      [1234, 1.234],
      [1234.5],
    ]);
  });
});
