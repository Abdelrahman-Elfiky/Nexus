import { redactString } from "./security/redact.js";

export interface Logger {
  debug(scope: string, msg: string): void;
  info(scope: string, msg: string): void;
  warn(scope: string, msg: string): void;
  error(scope: string, msg: string): void;
}

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof LEVELS;

/** Local logs only; every line passes through the redaction filter. */
export function consoleLogger(level: LogLevel = "info"): Logger {
  const min = LEVELS[level];
  const out = (l: LogLevel) => (scope: string, msg: string) => {
    if (LEVELS[l] < min) return;
    process.stderr.write(`${new Date().toISOString()} ${l.toUpperCase()} [${scope}] ${redactString(msg)}\n`);
  };
  return { debug: out("debug"), info: out("info"), warn: out("warn"), error: out("error") };
}

export function memoryLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const out = (l: string) => (scope: string, msg: string) => { lines.push(`${l} [${scope}] ${redactString(msg)}`); };
  return { lines, debug: out("debug"), info: out("info"), warn: out("warn"), error: out("error") };
}
