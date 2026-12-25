/** Runs `work` and records how long it took as the performance measure `name`: until it settles, if it is a promise. */
export function timed<T>(name: string, work: () => T): T {
  const start = performance.now();
  const end = () => performance.measure(name, { start, end: performance.now() });
  const out = work();
  if (out instanceof Promise) return out.finally(end) as T;
  end();
  return out;
}
