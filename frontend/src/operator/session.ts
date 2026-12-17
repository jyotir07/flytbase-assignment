const STORAGE_KEY = 'lir.operator';

export interface OperatorSession {
  token: string;
  expiresAt: number;
}

// Tab-scoped: the session ends with the tab, and the operator key itself is never stored.
export function loadOperatorSession(): OperatorSession | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as OperatorSession | null;
    return s && s.expiresAt > Date.now() ? s : null;
  } catch {
    return null;
  }
}

export function saveOperatorSession(s: OperatorSession | null): void {
  try {
    if (s) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Without storage the operator signs in again after a reload.
  }
}
