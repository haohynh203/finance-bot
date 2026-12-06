/** lib/types.ts imports DTO types from Worker services; these names only need to exist for type resolution. */
interface D1Result {
  results: unknown[];
  meta: { changes?: number };
}
interface D1PreparedStatement {
  bind(...v: unknown[]): D1PreparedStatement;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<D1Result>;
}
interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(s: D1PreparedStatement[]): Promise<D1Result[]>;
}
interface Fetcher {
  fetch(r: Request): Promise<Response>;
}
