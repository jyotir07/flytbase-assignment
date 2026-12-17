#!/usr/bin/env node
/**
 * The QA system must be blind to injected bugs (ASG: "must not be told which bug is active"). This fails if any file
 * under qa/ references the injection mechanism, its configuration, the blind-trial tooling, or any bug id.
 *
 *   node scripts/check-qa-isolation.mjs
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUG_IDS } from './bugs.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const QA = join(ROOT, 'qa');
const FORBIDDEN = ['INJECT_BUGS', '__injected', 'injected.js', 'blind-trial', 'sealed.json', 'bugs.mjs', 'src/bugs', ...BUG_IDS];

const files = [];
const walk = (d) => {
  for (const n of readdirSync(d)) {
    if (n === 'node_modules' || n === 'reports') continue;
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|mts|mjs|js|json)$/.test(n)) files.push(p);
  }
};
walk(QA);

const hits = [];
for (const f of files) {
  const text = readFileSync(f, 'utf8');
  for (const term of FORBIDDEN) if (text.includes(term)) hits.push(`${relative(ROOT, f)}: "${term}"`);
}
console.log(`checked ${files.length} files under qa/ for ${FORBIDDEN.length} forbidden terms`);
if (hits.length) {
  console.error(`ISOLATION VIOLATED:\n  ${hits.join('\n  ')}`);
  process.exit(1);
}
console.log('isolation OK: the QA system has no reference to the bug injection mechanism or any bug id');
