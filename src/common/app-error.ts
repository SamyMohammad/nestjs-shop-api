// A domain error that knows its HTTP status. The problem filter turns it into problem+json.
export class AppError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly members?: Record<string, unknown>,
  ) {
    super(message);
  }
}
