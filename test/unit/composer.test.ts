import { TOOL_CATALOG } from '../../src/application/tool-catalog';
import { composeAnswer, helpText, ToolOutcome } from '../../src/domain/composer';
import { checkGrounding } from '../../src/domain/grounding';
import { replay } from '../support/memory';

async function allOutcomes(): Promise<ToolOutcome[]> {
  const connectors = replay();
  return Promise.all(
    TOOL_CATALOG.map(async (t) => {
      const args = Object.fromEntries(
        Object.entries(t.input).map(([k, s]) => [k, s.parse(undefined)]),
      );
      return { tool: t.name, ok: true, result: await t.run(connectors, args) } as ToolOutcome;
    }),
  );
}

describe('answer composer on the recorded ecosystem snapshot', () => {
  it.each(['en', 'tr'] as const)('writes a fully grounded brief in %s', async (lang) => {
    const outcomes = await allOutcomes();
    const answer = composeAnswer(outcomes, lang);
    const report = checkGrounding(
      answer,
      outcomes.map((o) => (o.ok ? o.result : null)),
    );
    expect(report.ungrounded).toEqual([]);
    expect(report.checked).toBeGreaterThan(30);
    expect(answer).toContain(lang === 'tr' ? 'Dikkat gerektirenler' : 'Needs attention');
    expect(answer).toContain('TUBE-ST');
    expect(answer).toContain('NRD-2026-1207');
  });

  it('reports a failed tool and still answers the rest', () => {
    const answer = composeAnswer(
      [
        {
          tool: 'get_fraud_risk',
          ok: false,
          error: 'fraud: /v1/decisions timed out after 3000 ms',
        },
        { tool: 'get_critical_stock', ok: true, result: { outOfStock: 0, critical: 0, items: [] } },
      ],
      'en',
    );
    expect(answer).toContain(
      'get_fraud_risk is unavailable right now (fraud: /v1/decisions timed out after 3000 ms)',
    );
    expect(answer).toContain('No product is at or below its reorder point.');
    expect(answer).toContain('Nothing urgent');
  });

  it('has a help text in both languages', () => {
    expect(helpText('en')).toContain('cash');
    expect(helpText('tr')).toContain('nakit');
  });
});
