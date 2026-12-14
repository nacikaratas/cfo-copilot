import { z } from 'zod';
import { UpstreamError } from '../../domain/errors';
import { ServiceName } from '../../domain/snapshots';

/** The one thing connectors need from HTTP: GET a path and validate the JSON against the service's contract. */
export interface HttpJson {
  readonly service: ServiceName;
  get<T>(path: string, schema: z.ZodType<T>): Promise<T>;
}

export function parseContract<T>(
  service: ServiceName,
  path: string,
  schema: z.ZodType<T>,
  body: unknown,
): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new UpstreamError(
      service,
      `unexpected response from ${path}: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
    );
  }
  return parsed.data;
}

/** Live HTTP with a hard timeout: a slow service fails its own tool, never the whole answer. */
export class FetchHttp implements HttpJson {
  constructor(
    readonly service: ServiceName,
    private readonly baseUrl: string,
    private readonly timeoutMs: number,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const body = await this.raw(path);
    return parseContract(this.service, path, schema, body);
  }

  async raw(path: string): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImpl(joinUrl(this.baseUrl, path), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // duck-typed: the abort reason is a DOMException, which is not `instanceof Error` in every realm
      const timedOut = (error as { name?: unknown } | null)?.name === 'TimeoutError';
      const reason = timedOut ? `timed out after ${this.timeoutMs} ms` : 'unreachable';
      throw new UpstreamError(this.service, `${path} ${reason}`);
    }
    if (!response.ok)
      throw new UpstreamError(this.service, `${path} returned HTTP ${response.status}`);
    return response.json();
  }
}

/**
 * "http://gw/stock/" + "/alerts/low-stock" -> "http://gw/stock/alerts/low-stock". `new URL(path, base)` would drop the
 * base path for an absolute path, which breaks services published behind a reverse proxy under a prefix.
 */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

export type Recording = Record<string, unknown>;

/** Serves responses captured from the running ecosystem (scripts/snapshot.ts) so the copilot runs anywhere. */
export class ReplayHttp implements HttpJson {
  constructor(
    readonly service: ServiceName,
    private readonly recording: Recording,
  ) {}

  async get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    if (!(path in this.recording))
      throw new UpstreamError(this.service, `no recorded response for ${path}`);
    return parseContract(this.service, path, schema, this.recording[path]);
  }
}

/** Wraps live HTTP and keeps every raw response, to write a new replay snapshot. */
export class RecordingHttp implements HttpJson {
  readonly recording: Recording = {};
  constructor(private readonly inner: FetchHttp) {}

  get service(): ServiceName {
    return this.inner.service;
  }

  async get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const body = await this.inner.raw(path);
    this.recording[path] = body;
    return parseContract(this.service, path, schema, body);
  }
}
