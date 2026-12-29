export interface TimedFormalSolve<T> {
  result: T;
  formal_solver_ms: number;
}

export function measureFormalSolve<T>(solve: () => T, now: () => number): TimedFormalSolve<T> {
  const startedAt = now();
  const result = solve();
  return { result, formal_solver_ms: now() - startedAt };
}
