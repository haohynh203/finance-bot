/** Thin typed helpers over the D1 binding. All SQL uses bound parameters (no string interpolation of input). */

export type Param = string | number | null;

export class Db {
  constructor(readonly d1: D1Database) {}

  stmt(sql: string, ...params: Param[]): D1PreparedStatement {
    return this.d1.prepare(sql).bind(...params);
  }

  async all<T>(sql: string, ...params: Param[]): Promise<T[]> {
    const r = await this.stmt(sql, ...params).all<T>();
    return r.results ?? [];
  }

  async first<T>(sql: string, ...params: Param[]): Promise<T | null> {
    return (await this.stmt(sql, ...params).first<T>()) ?? null;
  }

  async run(sql: string, ...params: Param[]): Promise<number> {
    const r = await this.stmt(sql, ...params).run();
    return r.meta?.changes ?? 0;
  }

  /** D1 batch executes statements in a single implicit transaction: all succeed or all roll back. */
  async batch(stmts: D1PreparedStatement[]): Promise<D1Result[]> {
    if (stmts.length === 0) return [];
    return this.d1.batch(stmts);
  }
}

export const bool = (v: unknown) => v === 1 || v === true;
export const b2i = (v: boolean | undefined | null) => (v ? 1 : 0);
