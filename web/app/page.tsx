'use client';

import { Fragment, ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Answer, call, Connectors, Conversation, Slo, Step, StoredMessage, Tool } from '../lib/api';

const REPOS: Record<string, string> = {
  ledger: 'ledger-core · day 01',
  stock: 'stockwise · day 05',
  reconcile: 'reconcile-ai · day 10',
  fraud: 'fraudshield · day 11',
  procure: 'procurepilot · day 13',
};

const SUGGESTIONS = [
  'Bu ay nakit durumumuz ne, riskli işlem var mı, hangi stoklar kritik?',
  'Give me the morning brief',
  'What is our profit and net margin?',
  'Mutabakatta ve satın almada bekleyen ne var?',
];

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  answer?: Pick<Answer, 'provider' | 'grounding' | 'fallback' | 'rejectedNumbers' | 'steps'>;
}

/** Tiny renderer for the copilot's answers: **bold**, "- " bullets and paragraphs. */
function Markdown({ text }: { text: string }) {
  const inline = (s: string): ReactNode[] =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>,
    );
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length > 0) blocks.push(<ul key={blocks.length}>{bullets.map((b, i) => <li key={i}>{inline(b)}</li>)}</ul>);
    bullets = [];
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('- ')) bullets.push(line.slice(2));
    else {
      flush();
      if (line.trim() !== '') blocks.push(<p key={blocks.length}>{inline(line)}</p>);
    }
  }
  flush();
  return <>{blocks}</>;
}

function ToolCard({ step, open }: { step: Step; open: boolean }) {
  const args = Object.keys(step.args ?? {}).length ? JSON.stringify(step.args) : '{}';
  return (
    <details className="tool" open={open}>
      <summary>
        <span className={`pill ${step.ok ? 'ok' : 'bad'}`}>{step.ok ? 'ok' : 'error'}</span>
        <span className="mono">
          {step.tool}({args})
        </span>
        {step.meta && (
          <span className="muted mono">
            {step.meta.latencyMs} ms · {step.meta.source}
            {step.meta.cacheHit ? ' · cache hit' : ''}
          </span>
        )}
      </summary>
      <pre className="mono">{step.ok ? JSON.stringify(step.result, null, 2) : step.error}</pre>
    </details>
  );
}

function AssistantMessage({ turn, expandFirst }: { turn: Turn; expandFirst: boolean }) {
  const a = turn.answer;
  return (
    <div className="msg assistant" data-testid="answer">
      {a && (
        <>
          <div className="meta">
            {a.grounding.grounded ? (
              <span className="pill ok">✓ grounded · {a.grounding.checked} numbers traced to tool results</span>
            ) : (
              <span className="pill bad">ungrounded: {a.grounding.ungrounded.join(', ')}</span>
            )}
            {a.fallback && (
              <span className="pill warn">
                model draft rejected{a.rejectedNumbers.length ? ` (invented ${a.rejectedNumbers.join(', ')})` : ''} → deterministic answer
              </span>
            )}
            <span className="muted">{a.steps.length} MCP tool call(s) · {a.provider}</span>
          </div>
          {a.steps.length > 0 && (
            <div className="tools">
              {a.steps.map((s, i) => (
                <ToolCard key={i} step={s} open={expandFirst && i === 0} />
              ))}
            </div>
          )}
        </>
      )}
      <Markdown text={turn.content} />
    </div>
  );
}

export default function Page() {
  const [connectors, setConnectors] = useState<Connectors | null>(null);
  const [tools, setTools] = useState<Tool[]>([]);
  const [slo, setSlo] = useState<Slo[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const refreshSide = useCallback(async () => {
    const [c, s, list] = await Promise.all([
      call<Connectors>('/v1/connectors'),
      call<Slo[]>('/v1/audit/slo?hours=24'),
      call<Conversation[]>('/v1/conversations'),
    ]);
    setConnectors(c);
    setSlo(s);
    setConversations(list);
  }, []);

  useEffect(() => {
    refreshSide().catch((e: unknown) => setError(String(e)));
    call<Tool[]>('/v1/tools').then(setTools).catch(() => undefined);
  }, [refreshSide]);

  useEffect(() => {
    // braces matter: newer browsers return a Promise from scrollIntoView, which React would take for a cleanup function
    bottom.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns]);

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    setInput('');
    setTurns((t) => [...t, { role: 'user', content: text }]);
    try {
      const a = await call<Answer>('/v1/chat', 'POST', { message: text, conversationId: conversationId ?? undefined });
      setConversationId(a.conversationId);
      setTurns((t) => [...t, { role: 'assistant', content: a.answer, answer: a }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
    // side panels refresh after the answer is shown (a down service makes the health probe wait for its timeout)
    void refreshSide().catch(() => undefined);
  }

  async function open(id: string) {
    const { messages } = await call<{ messages: StoredMessage[] }>(`/v1/conversations/${id}`);
    setConversationId(id);
    setTurns(
      messages.map((m) => ({
        role: m.role,
        content: m.content,
        answer:
          m.role === 'assistant' && m.trace
            ? {
                provider: m.trace.provider,
                fallback: m.trace.fallback,
                rejectedNumbers: m.trace.rejectedNumbers ?? [],
                steps: m.trace.steps,
                grounding: { grounded: m.grounded === true, checked: 0, ungrounded: [] },
              }
            : undefined,
      })),
    );
  }

  return (
    <div className="layout">
      <header className="top">
        <h1>cfo-copilot</h1>
        <span className="muted">AI CFO assistant over the Model Context Protocol · Ledgerline day 15</span>
        {connectors && <span className={`pill ${connectors.mode}`}>connectors: {connectors.mode}</span>}
        {connectors && <span className="pill">model: {connectors.llm}</span>}
      </header>

      <aside>
        <section className="panel">
          <h2>Ledgerline services</h2>
          {connectors?.services.map((s) => (
            <div className="row" key={s.service} title={s.error ?? ''}>
              <span>
                <span className={`dot ${s.ok ? 'ok' : 'bad'}`} />
                {REPOS[s.service] ?? s.service}
              </span>
              <span className="muted mono">{connectors.mode === 'live' ? `${s.latencyMs} ms` : 'recorded'}</span>
            </div>
          ))}
          {connectors?.snapshotCapturedAt && (
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              replaying responses recorded from the running ecosystem at {connectors.snapshotCapturedAt.slice(0, 16).replace('T', ' ')} UTC
            </div>
          )}
        </section>
        <section className="panel">
          <h2>MCP tools (read-only)</h2>
          {tools.map((t) => (
            <div key={t.name} className="mono" title={t.description} style={{ padding: '2px 0' }}>
              {t.name}
            </div>
          ))}
        </section>
        <section className="panel">
          <h2>Conversations</h2>
          <button className="conv" onClick={() => { setConversationId(null); setTurns([]); }}>
            + new conversation
          </button>
          {conversations.map((c) => (
            <button key={c.id} className={`conv ${c.id === conversationId ? 'active' : ''}`} onClick={() => void open(c.id)}>
              {c.title}
              <span className="muted"> · {c.messages}</span>
            </button>
          ))}
        </section>
      </aside>

      <main className="chat">
        <div className="thread">
          {turns.length === 0 && (
            <div className="empty">
              Ask about cash, profit, stock, reconciliation, fraud or procurement. The copilot calls MCP tools on the five services and
              shows every call; every number in an answer is checked against the tool results.
            </div>
          )}
          {turns.map((t, i) =>
            t.role === 'user' ? (
              <div key={i} className="msg user">
                {t.content}
              </div>
            ) : (
              <AssistantMessage key={i} turn={t} expandFirst={i === turns.length - 1} />
            ),
          )}
          {busy && <div className="muted">calling tools…</div>}
          {error && <div className="error">{error}</div>}
          <div ref={bottom} />
        </div>
        <div>
          <div className="composer">
            <textarea
              value={input}
              placeholder="Ask the CFO copilot…"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void ask(input);
                }
              }}
            />
            <button className="primary" disabled={busy || input.trim() === ''} onClick={() => void ask(input)}>
              Ask
            </button>
          </div>
          <div className="chips">
            {SUGGESTIONS.map((s) => (
              <button key={s} className="chip" onClick={() => void ask(s)}>
                {s}
              </button>
            ))}
          </div>
        </div>
      </main>

      <aside>
        <section className="panel">
          <h2>Tool SLOs · last 24 h</h2>
          <table>
            <thead>
              <tr>
                <th>tool</th>
                <th>calls</th>
                <th>err %</th>
                <th>cache %</th>
                <th>p95 ms</th>
              </tr>
            </thead>
            <tbody>
              {slo.map((r) => (
                <tr key={r.tool}>
                  <td className="mono">{r.tool.replace(/^get_/, '')}</td>
                  <td>{r.calls}</td>
                  <td>{r.errorRatePct}</td>
                  <td>{r.cacheHitPct}</td>
                  <td>{Math.round(r.p95Ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted" style={{ fontSize: 12, marginTop: 8 }}>
            From the append-only <span className="mono">tool_calls</span> audit table (index-only scan). Every MCP client is audited:
            this copilot, Streamable HTTP clients and stdio clients.
          </div>
        </section>
        <section className="panel">
          <h2>Guardrails</h2>
          <div style={{ fontSize: 13 }}>
            <p>· All six tools are read-only (MCP annotations, no write endpoints called).</p>
            <p>· A number that no tool returned rejects the model&apos;s draft; the deterministic composer answers instead.</p>
            <p>· Budget: 4 model rounds, 8 tool calls per question.</p>
            <p>· A slow or failing service fails only its own tool; the answer says what is missing.</p>
          </div>
        </section>
      </aside>
    </div>
  );
}
