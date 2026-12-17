import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/** A fresh directory per run, so a re-run (or a crash) never overwrites earlier evidence. */
export function runDir(name: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(process.cwd(), '..', 'evidence', name, 'runs', stamp);
  mkdirSync(dir, { recursive: true });
  return dir;
}
