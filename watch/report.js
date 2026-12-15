// The words of a check: the commit message and the pull request body.
const NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
export const marker = (agent, version) => `<!-- watch:${agent}:${version} -->`;

const rows = [['model requests', 'requests'], ['processes left after quitting', 'processes'], ['MB of program copies', 'diskMb'], ['other contacts', 'endpoints'], ['ordered file made', 'file']];
const cell = (m, key) => (key === 'endpoints' ? m.endpoints.length : m[key]);
const table = (before, after) => ['| | before | after |', '| --- | --- | --- |',
  ...rows.map(([name, key]) => `| ${name} | ${cell(before, key)} | ${cell(after, key)} |`)].join('\n');

export function title(result) {
  const name = `${NAMES[result.agent]} ${result.to}`;
  if (result.channel === 'stable') return `chore(watch): ${name} (stable channel) measured`;
  if (result.verdict === 'unchanged') return `chore(watch): ${name} checked, nothing new`;
  if (result.switches.length) return `feat(list): ${result.switches.map((s) => s.title.toLowerCase().replace(/\.$/, '')).slice(0, 2).join(', ')} on ${name}`.slice(0, 100);
  return `fix(list): ${name} behaves differently, measurement updated`;
}

/** The line `scan` prints for a version the watch checked. */
export const summary = (result) => (result.lines.length ? result.lines.join('; ') : `same result as ${result.from}`)
  + (result.channel === 'stable' ? ' (stable channel)' : '');

export function body(result) {
  const out = [marker(result.agent, result.to), `${NAMES[result.agent]} ${result.to} was tried against ${result.from} with three prompts and a pause, once with factory settings and once after \`quiet\`. The agents ran offline against a stand-in model server.`];
  if (result.channel === 'stable') {
    out.push(`This is the version of ${NAMES[result.agent]}'s stable channel. Merging this records it as checked, with any difference from ${result.from} below, so \`scan\` shows it as measured.`);
  } else if (result.verdict === 'unchanged') {
    out.push('Nothing measured changed and no new switch needs attention. Merging this records the version as checked, so `scan` shows it as measured.');
  } else {
    out.push(`Why this is open: ${result.reasons.join('; ')}.`);
    out.push(result.routine
      ? 'The quiet agent did the task and does no more unasked than before, so this needs no decision: merge it once its checks pass.'
      : 'This needs a person: read the points below, then merge or close it.');
  }
  out.push('### Factory settings', table(result.base.factory, result.now.factory), '### After quiet', table(result.base.quiet, result.now.quiet));
  if (result.lines.length) out.push('### What changed', ...result.lines.map((l) => `- ${l}`));
  const c = result.candidates;
  if (c.admitted.length) out.push('### Switches added', ...c.admitted.map((a) => `- \`${a.candidate.key} = ${JSON.stringify(a.candidate.value)}\`: removes ${a.cost}. [Source](${a.candidate.source})`));
  if (c.broke.length) out.push('### Switches that stop the task', ...c.broke.map((b) => `- \`${b.candidate.key}\`: the ordered file was ${b.result}.`));
  if (c.pending.length) out.push('### New switches for usage data or updates', 'These are never added without a person, because turning them off has a cost the list must name.', ...c.pending.map((p) => `- \`${p.key}\`: ${p.title}`));
  if (result.noisy.length) out.push(`Two runs of the same version disagreed on: ${result.noisy.join(', ')}. The recorded value was kept for those.`);
  if (result.notes.length) out.push('### Changelog lines about defaults or switches', ...result.notes.slice(0, 20).map((n) => `- ${n.version}: ${n.text}`));
  if (c.ineffective.length) out.push(`${c.ineffective.length} new switch(es) were tried and changed nothing measured; they are recorded as seen.`);
  return out.join('\n\n');
}
