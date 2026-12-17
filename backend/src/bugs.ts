/**
 * Deliberately injectable defects for blind QA trials (M6). Off unless INJECT_BUGS lists them; the catalogue and
 * what each breaks for users live operator-side in scripts/bugs.mjs. Never set INJECT_BUGS outside a trial.
 */
export type BackendBug = 'dm-leak' | 'resume-ignores-cursor' | 'history-attribution' | 'end-keeps-telemetry' | 'cross-incident-token';

const active = new Set((process.env.INJECT_BUGS ?? '').split(',').map((s) => s.trim()).filter(Boolean));

export const bug = (id: BackendBug): boolean => active.has(id);
