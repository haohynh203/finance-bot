import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/**
 * Minimal D1 binding on top of real SQLite (node:sqlite), loading the production migrations.
 * batch() runs inside one transaction and rolls back on any failure — the D1 guarantee the ledger relies on.
 * This is a test double; behaviour on real D1 is verified separately with `wrangler dev --local`.
 */
export interface TestD1 extends D1Database {
  raw: DatabaseSync;
  failOn: RegExp | null;
}

/** `stopBefore`: leave later migrations out (apply them with `migrateRest`), to test a data migration. */
export function createTestD1(stopBefore?: string): TestD1 & { migrateRest: () => void } {
  const raw = new DatabaseSync(":memory:");
  const dir = new URL("../../migrations/", import.meta.url);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const run = (list: string[]) => {
    for (const f of list) raw.exec(readFileSync(new URL(f, dir), "utf8"));
  };
  const cut = stopBefore ? files.findIndex((f) => f >= stopBefore) : -1;
  run(cut < 0 ? files : files.slice(0, cut));
  raw.exec("PRAGMA foreign_keys = ON");
  const d1 = { raw, failOn: null as RegExp | null } as unknown as TestD1;

  const make = (sql: string, params: unknown[]) => {
    const exec = () => {
      if (d1.failOn?.test(sql)) throw new Error("D1_ERROR: simulated failure");
      const st = raw.prepare(sql);
      if (st.columns().length > 0) {
        const results = st.all(...(params as never[])).map((r) => ({ ...(r as object) }));
        const changes = /^\s*(insert|update|delete)/i.test(sql) ? results.length : 0;
        return { success: true, results, meta: { changes } };
      }
      const r = st.run(...(params as never[]));
      return { success: true, results: [], meta: { changes: Number(r.changes) } };
    };
    return {
      bind: (...p: unknown[]) => make(sql, p),
      all: async () => exec(),
      run: async () => exec(),
      first: async () => exec().results[0] ?? null,
      exec,
    };
  };

  Object.assign(d1, {
    prepare: (sql: string) => make(sql, []),
    batch: async (stmts: Array<{ exec: () => unknown }>) => {
      raw.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.exec());
        raw.exec("COMMIT");
        return out;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    },
  });
  return Object.assign(d1, { migrateRest: () => run(cut < 0 ? [] : files.slice(cut)) });
}
