import { z } from 'zod';
import { NotFoundError, UpstreamError, ValidationError } from '../domain/errors';
import { AuditLog, Caller, Connectors, ToolCache } from './ports';
import { findTool } from './tool-catalog';

export interface CallContext {
  caller: Caller;
  conversationId: string | null;
}

export interface ToolExecution {
  result: unknown;
  source: Connectors['mode'];
  cacheHit: boolean;
  latencyMs: number;
}

/**
 * Runs one tool: validates the arguments, serves from the shared cache or calls the services, and writes one audit
 * row per call whatever the outcome. Every MCP transport (in-process copilot, Streamable HTTP, stdio) goes through here.
 */
export class ToolExecutor {
  constructor(
    private readonly connectors: Connectors,
    private readonly cache: ToolCache,
    private readonly audit: AuditLog,
    private readonly now: () => number = () => performance.now(),
  ) {}

  async execute(name: string, rawArgs: unknown, ctx: CallContext): Promise<ToolExecution> {
    const tool = findTool(name);
    if (!tool) throw new NotFoundError(`unknown tool "${name}"`);
    const parsed = z
      .object(tool.input)
      .strict()
      .safeParse(rawArgs ?? {});
    if (!parsed.success) {
      throw new ValidationError(
        `${name}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'args'} ${i.message}`).join('; ')}`,
      );
    }
    const args = parsed.data as Record<string, unknown>;
    const started = this.now();
    const base = {
      conversationId: ctx.conversationId,
      caller: ctx.caller,
      tool: name,
      args,
      source: this.connectors.mode,
    };
    try {
      const { value, hit } = await this.cache.getOrLoad(name, args, tool.ttlSeconds, () =>
        tool.run(this.connectors, args),
      );
      const latencyMs = Math.round(this.now() - started);
      await this.audit.record({ ...base, status: 'ok', cacheHit: hit, latencyMs, error: null });
      return { result: value, source: this.connectors.mode, cacheHit: hit, latencyMs };
    } catch (error) {
      const latencyMs = Math.round(this.now() - started);
      const message = error instanceof Error ? error.message : String(error);
      await this.audit.record({
        ...base,
        status: 'error',
        cacheHit: false,
        latencyMs,
        error: message.slice(0, 500),
      });
      if (error instanceof UpstreamError) throw error;
      throw new UpstreamError(name, message);
    }
  }
}
