export interface StoredSession {
  participantId: string;
  token: string;
  /** Only the creator holds it; needed to show the join link. */
  joinSecret?: string;
}

const key = (incidentId: string) => `lir.session.${incidentId}`;

export function loadSession(incidentId: string): StoredSession | null {
  try {
    const raw = localStorage.getItem(key(incidentId));
    return raw ? (JSON.parse(raw) as StoredSession) : null;
  } catch {
    return null;
  }
}

export function saveSession(incidentId: string, s: StoredSession): void {
  try {
    localStorage.setItem(key(incidentId), JSON.stringify(s));
  } catch {
    // Without storage a reload loses the session; the participant can rejoin from the link.
  }
}

export function clearSession(incidentId: string): void {
  try {
    localStorage.removeItem(key(incidentId));
  } catch {
    // nothing to clear
  }
}

export function joinLink(incidentId: string, secret: string): string {
  return `${window.location.origin}/i/${incidentId}/join#k=${secret}`;
}
