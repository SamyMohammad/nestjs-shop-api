import { setImmediate as tick } from 'node:timers/promises';

export type LogLine = Record<string, unknown>;

// An in-memory pino destination: the tests read back exactly what would have gone to stdout.
export function captureLogs() {
  const chunks: string[] = [];
  const lines = (): LogLine[] => chunks.map((chunk) => JSON.parse(chunk) as LogLine);
  return {
    stream: { write: (chunk: string) => void chunks.push(chunk) },
    raw: () => chunks.join(''),
    lines,
    clear: () => void chunks.splice(0),
    // The access log is written when the response finishes, which can be a tick after the
    // client has read it.
    async find(predicate: (line: LogLine) => boolean): Promise<LogLine[]> {
      for (let i = 0; i < 200; i++) {
        const found = lines().filter(predicate);
        if (found.length > 0) return found;
        await tick();
      }
      return [];
    },
  };
}
