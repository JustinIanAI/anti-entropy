export type SetScalar = string | number;

function compareScalars(left: SetScalar, right: SetScalar): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function setDifference<T extends SetScalar>(left: Iterable<T>, right: Iterable<T>): T[] {
  const excluded = new Set(right);
  return [...new Set(left)].filter((value) => !excluded.has(value)).sort(compareScalars);
}

export function isSubset<T>(subset: Iterable<T>, superset: Iterable<T>): boolean {
  const containing = new Set(superset);
  return [...new Set(subset)].every((value) => containing.has(value));
}

export function setEqual<T>(left: Iterable<T>, right: Iterable<T>): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  return leftSet.size === rightSet.size && isSubset(leftSet, rightSet);
}
