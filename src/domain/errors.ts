/** Base class for errors the HTTP layer maps to 4xx responses. */
export abstract class DomainError extends Error {
  abstract readonly status: number;
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends DomainError {
  readonly status = 400;
}

export class NotFoundError extends DomainError {
  readonly status = 404;
}

/** An upstream service (ledger, stock, ...) failed or timed out. Mapped to 502 when it reaches HTTP. */
export class UpstreamError extends DomainError {
  readonly status = 502;
  constructor(
    readonly service: string,
    message: string,
  ) {
    super(`${service}: ${message}`);
  }
}
