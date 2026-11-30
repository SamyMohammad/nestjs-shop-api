// Connects the preload (tracing.ts), which starts the SDK, with the app, which has to flush it
// during shutdown. Both load this module once, and it imports nothing, so it is safe to preload.
type Flush = () => Promise<void>;

let pending: Flush | undefined;

export function registerTracingShutdown(flush: Flush): void {
  pending = flush;
}

// Sends the spans still in memory. Never throws and never waits longer than `timeoutMs`: an
// unreachable collector must not keep the process alive.
export async function shutdownTracing(
  timeoutMs: number,
  onError: (error: unknown) => void = () => {},
): Promise<void> {
  const flush = pending;
  pending = undefined;
  if (!flush) return;

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    await Promise.race([flush(), timeout]);
  } catch (error) {
    onError(error);
  } finally {
    clearTimeout(timer);
  }
}
