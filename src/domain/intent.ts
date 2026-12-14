import { ToolName, TOOL_NAMES } from './agent';
import { Lang } from './money';

/**
 * Deterministic intent routing for the offline planner: which tools does a question need? Matching runs on a folded
 * form (lower case, Turkish diacritics removed) so "kâr", "Kar" and "KÂR" all match.
 */
const KEYWORDS: Record<ToolName, string[]> = {
  get_cash_position: [
    'nakit',
    'kasa',
    'likidite',
    'banka bakiye',
    'cash',
    'liquidity',
    'bank balance',
  ],
  get_profit_and_loss: [
    'kar',
    'kari',
    'karimiz',
    'karli',
    'karlilik',
    'zarar',
    'gelir',
    'gider',
    'ciro',
    'marj',
    'profit',
    'loss',
    'revenue',
    'expense',
    'margin',
    'p&l',
    'income',
  ],
  get_critical_stock: ['stok', 'envanter', 'depo', 'stock', 'inventory', 'reorder', 'warehouse'],
  get_reconciliation_status: [
    'mutabakat',
    'eslesme',
    'eslesmemis',
    'ekstre',
    'reconcil',
    'unmatched',
    'statement',
  ],
  get_fraud_risk: ['risk', 'dolandiricilik', 'supheli', 'fraud', 'suspicious'],
  get_procurement_pipeline: [
    'satin alma',
    'satinalma',
    'siparis',
    'fatura',
    'onay',
    'tedarikci',
    'purchase',
    'procure',
    'invoice',
    'approval',
    'supplier',
    'po',
  ],
};

const BRIEF = [
  'genel durum',
  'ozet',
  'brifing',
  'nasil gidiyor',
  'her sey',
  'overview',
  'brief',
  'summary',
  'how are we doing',
  'everything',
];

const TURKISH_HINT = /[çğıöşüâî]|\b(ve|bu|ne|mi|mı|var|hangi|nedir|durum|nasıl|kaç)\b/i;

export function fold(text: string): string {
  return ` ${text
    .toLocaleLowerCase('tr')
    .replace(/[âà]/g, 'a')
    .replace(/[îı]/g, 'i')
    .replace(/[ûü]/g, 'u')
    .replace(/ç/g, 'c')
    .replace(/ğ/g, 'g')
    .replace(/ö/g, 'o')
    .replace(/ş/g, 's')
    .replace(/[^a-z0-9&]+/g, ' ')} `;
}

export function detectLanguage(text: string): Lang {
  return TURKISH_HINT.test(text) ? 'tr' : 'en';
}

/** Tools in catalogue order; an empty list means the question is out of scope. */
export function routeQuestion(question: string): ToolName[] {
  const folded = fold(question);
  const has = (keyword: string) => {
    const k = fold(keyword).trim();
    // Keywords of 4+ letters match as word prefixes (Turkish suffixes: "stoklar", "riskli"); shorter ones only as
    // whole words, so "kar" (profit) never fires on "karar" (decision) or "kart" (card).
    const tail = k.length >= 4 ? '' : '(\\s|$)';
    return new RegExp(`(^|\\s)${k}${tail}`).test(folded);
  };
  if (BRIEF.some(has)) return [...TOOL_NAMES];
  return TOOL_NAMES.filter((tool) => KEYWORDS[tool].some(has));
}
