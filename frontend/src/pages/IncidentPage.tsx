import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { OwnerPanel } from '../incident/OwnerPanel';
import { MessagesPanel, UrgentBanner } from '../incident/MessagesPanel';
import { NotesPanel } from '../incident/NotesPanel';
import { TimelinePanel } from '../incident/TimelinePanel';
import { WorkspaceContext } from '../incident/workspace';
import { useIncidentWorkspace } from '../incident/useIncidentWorkspace';
import { ParticipantList } from '../incident/ParticipantList';
import { formatDuration } from '../hooks/useNow';
import { joinLink } from '../incident/session';
import { TESTIDS } from '../testids';
import { CockpitPage } from './CockpitPage';

export function IncidentPage() {
  const { incidentId = '' } = useParams();
  const state = useIncidentWorkspace(incidentId);
  const [tab, setTab] = useState<'people' | 'messages' | 'notes' | 'timeline'>('people');
  const [confirmEnd, setConfirmEnd] = useState(false);

  if (state.status === 'no-session') {
    return (
      <div className="form-page">
        <div className="form-card" data-testid={TESTIDS.noSession}>
          <h1>You are not in this incident</h1>
          <p className="muted">Ask someone in the incident for a join link.</p>
          <Link to="/">Back to cockpit</Link>
        </div>
      </div>
    );
  }

  if (state.status === 'left') {
    return (
      <div className="form-page">
        <div className="form-card" data-testid={TESTIDS.leftNotice}>
          <h1>You left the incident</h1>
          <p className="muted">Others can see that you are no longer there. To come back, use the join link again.</p>
          <Link to="/">Back to cockpit</Link>
        </div>
      </div>
    );
  }

  const { workspace: w, telemetry, now } = state;
  const { view, ended, link, joinSecret } = w;
  const isOwner = view.ownerId === w.selfId;

  const brand = (
    <span className="incident-brand">
      <span className="title" data-testid={TESTIDS.incidentTitle}>
        {view.title || 'Incident'}
      </span>
      <span className={`pill pill-${ended ? 'ended' : 'active'}`} data-testid={TESTIDS.incidentStatus}>
        {ended ? 'ended' : 'active'}
      </span>
      {view.createdAt ? (
        <span className="muted" data-testid={TESTIDS.incidentElapsed} data-started-at={view.createdAt} data-ended-at={view.endedAt ?? ''}>
          {ended ? 'ran' : 'running'} {formatDuration((view.endedAt ?? now) - view.createdAt)}
        </span>
      ) : null}
    </span>
  );

  const headerExtra = (
    <>
      <span className={`badge badge-${link}`} data-testid={TESTIDS.incidentLink} title="Incident connection">
        incident {ended ? 'closed' : link}
      </span>
      {!ended && (
        <button className="btn btn-small" onClick={() => w.leave()} data-testid={TESTIDS.leaveButton}>
          Leave
        </button>
      )}
      {!ended && isOwner && (
        <button
          className={`btn btn-small ${confirmEnd ? 'btn-danger' : ''}`}
          onClick={() => (confirmEnd ? w.end() : setConfirmEnd(true))}
          data-testid={TESTIDS.endButton}
        >
          {confirmEnd ? 'Confirm end' : 'End incident'}
        </button>
      )}
    </>
  );

  const banner = ended ? (
    <div className="banner banner-ended" data-testid={TESTIDS.endedBanner}>
      Incident ended{view.endedAt ? ` at ${new Date(view.endedAt).toLocaleTimeString()}` : ''}. This is a read-only record; live access has stopped.
    </div>
  ) : w.actionError ? (
    <div className="banner banner-ended" role="alert">
      {w.actionError}
    </div>
  ) : null;

  const tabs = [
    { id: 'people' as const, label: 'People' },
    { id: 'messages' as const, label: `Messages${view.messages.length ? ` (${view.messages.length})` : ''}` },
    { id: 'notes' as const, label: 'Notes & marks' },
    { id: 'timeline' as const, label: ended ? 'Record' : 'Timeline' },
  ];

  const asideTop = (
    <>
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} data-testid={`tab-${t.id}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {w.pending.length > 0 && (
        <p className="muted" data-testid={TESTIDS.pendingWrites} data-count={w.pending.length}>
          {w.pending.length} waiting to send{link === 'connected' ? '…' : ' (offline: will send when the connection returns)'}
        </p>
      )}
      {tab === 'messages' && <MessagesPanel />}
      {tab === 'notes' && <NotesPanel />}
      {tab === 'timeline' && <TimelinePanel />}
      {tab === 'people' && (
        <>
          {!ended && joinSecret && (
            <section className="panel">
              <h2>Bring people in</h2>
              <div className="share-link">
                <input readOnly value={joinLink(incidentId, joinSecret)} data-testid={TESTIDS.joinLink} onFocus={(e) => e.target.select()} />
                <button
                  className="btn btn-small"
                  data-testid={TESTIDS.copyJoinLink}
                  onClick={() => void navigator.clipboard?.writeText(joinLink(incidentId, joinSecret)).catch(() => undefined)}
                >
                  Copy
                </button>
              </div>
              <p className="muted">Send this link through any channel. It works only for this incident.</p>
            </section>
          )}
          {!ended && isOwner && <OwnerPanel view={view} selfId={w.selfId} token={w.token} />}
          {!ended && (
            <p className="muted" data-testid={TESTIDS.geoStatus} data-geo={w.geo}>
              {w.geo === 'sharing'
                ? 'Sharing your location with this incident'
                : w.geo === 'denied'
                  ? 'Your location is not shared (permission refused)'
                  : w.geo === 'unsupported'
                    ? 'Your location is not available on this device'
                    : 'Waiting for your location…'}
            </p>
          )}
          <ParticipantList participants={view.participants} selfId={w.selfId} ownerId={view.ownerId} ended={ended} now={now} linkConnected={link === 'connected'} />
        </>
      )}
    </>
  );

  return (
    <WorkspaceContext.Provider value={w}>
      <CockpitPage
        brand={brand}
        headerExtra={headerExtra}
        asideTop={asideTop}
        banner={
          <>
            {banner}
            <UrgentBanner />
          </>
        }
        telemetry={telemetry}
      />
    </WorkspaceContext.Provider>
  );
}
