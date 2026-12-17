import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { IncidentEvent, IncidentView, MessageView } from '@cockpit/protocol';
import { ApiError, apiFetch } from '../api/client';
import type { IncidentLinkStatus } from './incident-socket';
import { Outbox, type OutboxItem } from './outbox';

export type GeoStatus = 'waiting' | 'sharing' | 'denied' | 'unsupported';

export interface Workspace {
  incidentId: string;
  selfId: string;
  token: string;
  view: IncidentView;
  events: IncidentEvent[];
  ended: boolean;
  link: IncidentLinkStatus;
  geo: GeoStatus;
  /** Only the creator holds it; needed to show the join link. */
  joinSecret?: string;
  /** Why the last leave or end request failed, if it did. */
  actionError: string | null;
  /** Writes not yet confirmed by the server (shown as "sending"). */
  pending: OutboxItem[];
  /** The last write the server refused for good, if any. */
  rejected: string | null;
  submit: (path: string, body: object, label: string, key: string) => void;
  name: (participantId: string) => string;
  leave: () => Promise<void>;
  end: () => Promise<void>;
}

export const WorkspaceContext = createContext<Workspace | null>(null);

export function useWorkspace(): Workspace {
  const w = useContext(WorkspaceContext);
  if (!w) throw new Error('useWorkspace outside an incident');
  return w;
}

export const newId = () => crypto.randomUUID();

/** One outbox per incident session; it outlives reloads through localStorage (outbox.ts). */
export function useOutbox(incidentId: string, token: string | undefined) {
  const [pending, setPending] = useState<OutboxItem[]>([]);
  const [rejected, setRejected] = useState<string | null>(null);
  const outbox = useMemo(() => {
    if (!token) return null;
    return new Outbox({
      storageKey: `lir.outbox.${incidentId}`,
      send: async (path, body) => {
        try {
          await apiFetch(`/api/incidents/${incidentId}${path}`, { method: 'POST', body, token });
          return { ok: true };
        } catch (e) {
          if (e instanceof ApiError) return { ok: false, status: e.status, error: e.message };
          return { ok: false, status: null, error: (e as Error).message };
        }
      },
      onRejected: (item, error) => setRejected(`${item.label} not sent: ${error}`),
    });
  }, [incidentId, token]);

  useEffect(() => {
    if (!outbox) return;
    setPending(outbox.pending());
    const off = outbox.onChange(setPending);
    // Retry on a steady beat and whenever the browser says the network is back.
    const retry = () => void outbox.flush();
    const timer = setInterval(retry, 3000);
    window.addEventListener('online', retry);
    void outbox.flush();
    return () => {
      off();
      clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [outbox]);

  return { outbox, pending, rejected };
}

/** Who should receive a message: its recipients, or for a broadcast everyone present except the sender. */
export function expectedRecipients(m: MessageView, view: IncidentView): string[] {
  if (m.audience !== 'all') return m.recipients;
  const present = view.participants.filter((p) => p.id !== m.from && (p.leftAt === null || m.delivered[p.id])).map((p) => p.id);
  return [...new Set([...present, ...Object.keys(m.delivered)])].filter((id) => id !== m.from);
}
