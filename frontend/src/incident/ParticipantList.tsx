import type { ParticipantRole, ParticipantView } from '@cockpit/protocol';
import { FreshnessBadge } from '../freshness/FreshnessBadge';
import { THRESHOLDS, freshnessOf } from '../freshness/freshness';
import { TESTIDS, participantRowTestId } from '../testids';

const ROLE_LABEL: Record<ParticipantRole, string> = {
  owner: 'operator team',
  drone_operator: 'drone operator',
  field: 'on the ground',
  remote: 'remote',
};

interface Props {
  participants: ParticipantView[];
  selfId: string;
  /** The current owner, which may differ from who joined with the owner role (hand-over). */
  ownerId: string | null;
  /** Once the incident has ended no presence is live, so none may be shown as online (PRD §8.1). */
  ended: boolean;
  now: number;
  /** Is this viewer's own incident connection up? If not, nobody's position can be called live. */
  linkConnected: boolean;
}

/** Location freshness (PRD §6.6 'a participant goes silent'): a participant who is offline cannot be live. */
export function participantLocationFreshness(p: ParticipantView, now: number, linkConnected: boolean) {
  return freshnessOf({
    sourceTs: p.location?.at ?? null,
    now,
    connected: linkConnected && p.connection === 'online' && p.leftAt === null,
    thresholds: THRESHOLDS.participant,
  });
}

export function ParticipantList({ participants, selfId, ownerId, ended, now, linkConnected }: Props) {
  const present = participants.filter((p) => p.leftAt === null);
  const left = participants.filter((p) => p.leftAt !== null);
  return (
    <section className="panel">
      <h2>
        People · {present.length} in incident{left.length > 0 ? ` · ${left.length} left` : ''}
      </h2>
      <ul className="participant-list" data-testid={TESTIDS.participantList}>
        {[...present, ...left].map((p) => {
          const state = p.leftAt !== null ? 'left' : ended ? 'ended' : p.connection;
          return (
            <li
              key={p.id}
              className={`participant-row ${p.leftAt !== null ? 'is-left' : ''}`}
              data-testid={participantRowTestId(p.id)}
              data-name={p.name}
              data-state={state}
            >
              <div className="participant-main">
                <span className="participant-name">
                  {p.name}
                  {p.id === selfId ? ' (you)' : ''}
                </span>
                <span className="participant-sub">
                  {p.organization} · {p.id === ownerId ? 'incident owner' : ROLE_LABEL[p.role]}
                </span>
              </div>
              {!ended && p.leftAt === null && (
                <FreshnessBadge source={`location-${p.id}`} label="Location" result={participantLocationFreshness(p, now, linkConnected)} sourceTs={p.location?.at ?? null} />
              )}
              <span className={`pill pill-${state}`}>{state === 'ended' ? 'session ended' : state}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
