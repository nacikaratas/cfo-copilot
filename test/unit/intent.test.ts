import { detectLanguage, fold, routeQuestion } from '../../src/domain/intent';
import { TOOL_NAMES } from '../../src/domain/agent';

describe('intent routing (offline planner)', () => {
  it('routes the headline question to cash, fraud and stock', () => {
    expect(
      routeQuestion('Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik?'),
    ).toEqual(['get_cash_position', 'get_critical_stock', 'get_fraud_risk']);
    expect(
      routeQuestion(
        'What is our cash position, any suspicious transactions, which stock is critical?',
      ),
    ).toEqual(['get_cash_position', 'get_critical_stock', 'get_fraud_risk']);
  });

  it('matches Turkish suffixes and diacritics but not look-alike words', () => {
    expect(routeQuestion('Kârımız ne durumda?')).toEqual(['get_profit_and_loss']);
    expect(routeQuestion('KAR marjı?')).toEqual(['get_profit_and_loss']);
    expect(routeQuestion('Bu karar kimde?')).toEqual([]); // "karar" is not "kar"
    expect(routeQuestion('Kart limiti nedir?')).toEqual([]);
    expect(routeQuestion('Mutabakatta eşleşmemiş kalem var mı?')).toEqual([
      'get_reconciliation_status',
    ]);
    expect(routeQuestion('Onay bekleyen siparişler ve faturalar')).toEqual([
      'get_procurement_pipeline',
    ]);
    expect(routeQuestion('Which PO is waiting?')).toEqual(['get_procurement_pipeline']);
  });

  it('a brief request asks for every tool; an off-topic one for none', () => {
    expect(routeQuestion('Genel durum özeti lütfen')).toEqual([...TOOL_NAMES]);
    expect(routeQuestion('Give me the morning brief')).toEqual([...TOOL_NAMES]);
    expect(routeQuestion('Write me a poem about the sea')).toEqual([]);
  });

  it('detects the language of the question', () => {
    expect(detectLanguage('Nakit durumumuz ne?')).toBe('tr');
    expect(detectLanguage('hangi stoklar kritik')).toBe('tr');
    expect(detectLanguage('What is our cash position?')).toBe('en');
    expect(fold('Şirketin KÂRI')).toBe(' sirketin kari ');
  });
});
