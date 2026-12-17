import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { latency, type CheckRecord, type Run } from './core';

export interface Summary {
  verdict: 'healthy' | 'failing' | 'inconclusive' | 'blocked';
  suite: string;
  seed: number;
  startedAt: string;
  finishedAt: string;
  counts: Record<string, number>;
  failures: Array<Pick<CheckRecord, 'scenario' | 'id' | 'requirement' | 'category' | 'where'>>;
  repro: string;
  /** False while the run is still going (or was killed): such a report is never healthy. */
  complete: boolean;
}

const esc = (s: unknown) => String(typeof s === 'string' ? s : JSON.stringify(s, null, 1)).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** results.json (everything), summary.json (the verdict), index.html (for people). */
export function writeReport(run: Run, complete = false): Summary {
  const counts: Record<string, number> = {};
  for (const c of run.checks) counts[c.verdict] = (counts[c.verdict] ?? 0) + 1;
  const failures = run.checks.filter((c) => c.verdict === 'fail');
  const summary: Summary = {
    // Healthy means everything that should be checked was checked and held; anything unchecked is not health.
    verdict: failures.length ? 'failing' : counts.inconclusive || !complete ? 'inconclusive' : counts.blocked ? 'blocked' : 'healthy',
    suite: run.suite,
    seed: run.seed,
    startedAt: run.startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    counts,
    failures: failures.map(({ scenario, id, requirement, category, where }) => ({ scenario, id, requirement, category, where })),
    complete,
    repro: `QA_OPERATOR_KEY=<key> npm run qa -w qa -- --suite ${run.suite} --seed ${run.seed}`,
  };
  writeFileSync(join(run.dir, 'summary.json'), JSON.stringify(summary, null, 2));
  writeFileSync(join(run.dir, 'results.json'), JSON.stringify({ summary, latencyMs: latency, checks: run.checks, log: run.log }, null, 2));

  const scenarios = [...new Set(run.checks.map((c) => c.scenario))];
  const row = (c: CheckRecord) => `<tr class="${c.verdict}"><td>${esc(c.verdict)}</td><td>${esc(c.id)}</td><td>${esc(c.requirement)}</td><td>${esc(c.category)}</td><td>${esc(c.where)}</td><td><pre>${esc(c.expected)}</pre></td><td><pre>${esc(c.observed)}</pre>${c.note ? `<div class="note">${esc(c.note)}</div>` : ''}</td><td>${c.evidence.map((e) => `<a href="${esc(e)}">${esc(e)}</a>`).join('<br>')}</td></tr>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>QA report</title>
<style>
:root{--bg:#fff;--fg:#111;--muted:#666;--line:#ddd;--fail:#fde2e1;--pass:#e3f6ea;--inc:#fff4d6;--ni:#eee;--blk:#e4e8f7}
@media (prefers-color-scheme: dark){:root{--bg:#121212;--fg:#eee;--muted:#aaa;--line:#333;--fail:#4a1f1d;--pass:#163524;--inc:#45390f;--ni:#2a2a2a;--blk:#1f2640}}
body{font:14px/1.45 system-ui,sans-serif;margin:16px;background:var(--bg);color:var(--fg)}h1{margin:0 0 4px}.muted,.note{color:var(--muted)}
table{border-collapse:collapse;width:100%;margin:8px 0 24px}td,th{border:1px solid var(--line);padding:4px 6px;vertical-align:top;text-align:left}
pre{margin:0;white-space:pre-wrap;word-break:break-word;max-width:420px}tr.fail{background:var(--fail)}tr.pass{background:var(--pass)}tr.inconclusive{background:var(--inc)}tr.not-implemented{background:var(--ni)}tr.blocked{background:var(--blk)}
.verdict{font-size:20px;font-weight:700}
</style></head><body>
<h1>QA report: <span class="verdict">${summary.verdict.toUpperCase()}</span></h1>
<p class="muted">Suite ${esc(run.suite)} · seed ${run.seed} · ${esc(summary.startedAt)} → ${esc(summary.finishedAt)} · ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(' · ')}</p>
<p class="muted">Reproduce: <code>${esc(summary.repro)}</code></p>
${failures.length ? `<h2>Failures</h2><table><tr><th>verdict</th><th>check</th><th>requirement</th><th>category</th><th>seen by</th><th>expected</th><th>observed</th><th>evidence</th></tr>${failures.map(row).join('')}</table>` : ''}
${scenarios.map((s) => `<h2>${esc(s)}</h2><table><tr><th>verdict</th><th>check</th><th>requirement</th><th>category</th><th>seen by</th><th>expected</th><th>observed</th><th>evidence</th></tr>${run.checks.filter((c) => c.scenario === s).map(row).join('')}</table>`).join('')}
</body></html>`;
  writeFileSync(join(run.dir, 'index.html'), html);
  return summary;
}
