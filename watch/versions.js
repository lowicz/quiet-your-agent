/** -1, 0 or 1 for plain x.y.z versions. */
export function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split('-')[0].split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  return 0;
}

export const isRelease = (version) => /^\d+\.\d+\.\d+$/.test(version);
