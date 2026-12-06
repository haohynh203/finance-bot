type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE = /token|secret|password|authorization|cookie|initdata|api[_-]?key|hash/i;

function redact(v: unknown, depth = 0): unknown {
  if (depth > 4 || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) out[k] = SENSITIVE.test(k) ? "[redacted]" : redact(val, depth + 1);
  return out;
}

export interface Logger {
  debug(msg: string, f?: object): void;
  info(msg: string, f?: object): void;
  warn(msg: string, f?: object): void;
  error(msg: string, f?: object): void;
  child(f: object): Logger;
}

/** Structured JSON logger. Never pass raw tokens; keys that look sensitive are redacted anyway. */
export function createLogger(level = "info", base: object = {}): Logger {
  const min = ORDER[level as Level] ?? 20;
  const emit = (lvl: Level, msg: string, f?: object) => {
    if (ORDER[lvl] < min) return;
    const line = JSON.stringify({
      level: lvl,
      msg,
      time: new Date().toISOString(),
      ...(redact({ ...base, ...f }) as object),
    });
    if (lvl === "error") console.error(line);
    else if (lvl === "warn") console.warn(line);
    else console.log(line);
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
    child: (f) => createLogger(level, { ...base, ...f }),
  };
}

export function errorFields(err: unknown): object {
  if (err instanceof Error) return { error: err.name, message: err.message.slice(0, 300) };
  return { error: String(err).slice(0, 300) };
}
