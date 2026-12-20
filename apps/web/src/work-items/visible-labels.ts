/** Splits labels into the ones shown in a compact row and the rest that collapses into "+n". */
export function splitVisibleLabels<T>(labels: T[], max = 2): { visible: T[]; rest: T[] } {
  return { visible: labels.slice(0, max), rest: labels.slice(max) };
}
