/** -1, 0 or 1 for plain x.y.z versions. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  return 0;
}

export const isRelease = (version) => /^\d+\.\d+\.\d+$/.test(version);

/**
 * Whether the stable channel's version still has to be measured: it exists, is not the
 * version the main record already holds, and the list does not have it as checked.
 */
export function stableToMeasure(stable, { recorded, checked }) {
  if (!stable || !isRelease(stable)) return false;
  if (stable === recorded) return false;
  return !checked.some((c) => c.version === stable);
}
