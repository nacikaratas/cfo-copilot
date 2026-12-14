const BUILT_IN = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3020';

/** `?api=http://localhost:3022` points the console at another local API (the guardrail demo); localhost only. */
function resolveApi(): string {
  if (typeof window === 'undefined') return BUILT_IN;
  const override = new URLSearchParams(window.location.search).get('api');
  return override && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(override) ? override : BUILT_IN;
}

export const API = resolveApi();

export interface CallMeta {
  source: string;
  cacheHit: boolean;
  latencyMs: number;
}
export interface Step {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  result?: unknown;
  error?: string;
  meta: CallMeta | null;
}
export interface Answer {
  conversationId: string;
  answer: string;
  provider: string;
  grounding: { grounded: boolean; checked: number; ungrounded: string[] };
  fallback: boolean;
  rejectedNumbers: string[];
  steps: Step[];
}
export interface StoredMessage {
  id: number;
  role: 'user' | 'assistant';
  content: string;
  grounded: boolean | null;
  trace: { provider: string; fallback: boolean; rejectedNumbers: string[]; steps: Step[] } | null;
}
export interface Conversation {
  id: string;
  title: string;
  messages: number;
  updatedAt: string;
}
export interface Connectors {
  mode: 'live' | 'replay';
  snapshotCapturedAt: string | null;
  llm: string;
  services: { service: string; ok: boolean; latencyMs: number; error?: string }[];
}
export interface Tool {
  name: string;
  description: string;
}
export interface Slo {
  tool: string;
  calls: number;
  errors: number;
  errorRatePct: number;
  cacheHitPct: number;
  p50Ms: number;
  p95Ms: number;
}

export async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const payload = (await res.json().catch(() => ({}))) as { message?: string };
  if (!res.ok) throw new Error(payload.message ?? `${res.status} ${res.statusText}`);
  return payload as T;
}
