/**
 * Structured logging. Rules (docs/security.md §6): never log envelopes, bodies, push tokens or
 * signatures; device ids are shortened; IP addresses only at debug level.
 */
export type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  log(level: Level, event: string, fields?: Record<string, string | number | boolean | undefined>): void;
}

export const short = (id: string | undefined): string | undefined => (id ? id.slice(0, 8) : undefined);

export function consoleLogger(min: Level = "info"): Logger {
  return {
    log(level, event, fields = {}) {
      if (ORDER[level] < ORDER[min]) return;
      const line = JSON.stringify({ ts: new Date().toISOString(), level, event, ...fields });
      (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
    },
  };
}

export const silentLogger: Logger = { log() {} };

/** Collects log lines in memory (tests assert that nothing sensitive is logged). */
export function memoryLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  return { lines, log: (level, event, fields = {}) => lines.push(JSON.stringify({ level, event, ...fields })) };
}
