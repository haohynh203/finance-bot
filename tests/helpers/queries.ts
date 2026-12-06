import type { TestD1 } from "./d1";

/**
 * Counts queries the way D1 limits them per Worker invocation (50 on the free plan): a batch() is one.
 * https://developers.cloudflare.com/d1/platform/limits/
 */
export function countQueries(d1: TestD1) {
  const counter = { n: 0 };
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const wrap = (s: any): any => ({
    ...s,
    bind: (...p: unknown[]) => wrap(s.bind(...p)),
    all: () => (counter.n++, s.all()),
    run: () => (counter.n++, s.run()),
    first: () => (counter.n++, s.first()),
  });
  const target = d1 as any;
  const prepare = target.prepare;
  const batch = target.batch;
  target.prepare = (sql: string) => wrap(prepare(sql));
  target.batch = (statements: unknown) => (counter.n++, batch(statements));
  return counter;
}
