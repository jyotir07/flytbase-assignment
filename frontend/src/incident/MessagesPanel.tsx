import { useState } from 'react';
import { isRecipient } from '@cockpit/protocol';
import type { MessageAudience, MessagePayload, MessageView } from '@cockpit/protocol';
import { TESTIDS } from '../testids';
import { expectedRecipients, newId, useWorkspace } from './workspace';

/** FR-4.2 / PRD §6.4: everyone, one person or a group; delivery and acknowledgement shown separately (D19). */
export function MessagesPanel() {
  const w = useWorkspace();
  const [audience, setAudience] = useState<MessageAudience>('all');
  const [to, setTo] = useState<Set<string>>(new Set());
  const [urgent, setUrgent] = useState(false);
  const [ackRequired, setAckRequired] = useState(false);
  const [about, setAbout] = useState('');
  const [text, setText] = useState('');
  const others = w.view.participants.filter((p) => p.id !== w.selfId && p.leftAt === null);
  const liveAnnotations = w.view.annotations.filter((a) => !a.retired);

  const send = () => {
    const clientId = newId();
    const body = {
      clientId,
      text,
      audience,
      recipients: audience === 'all' ? [] : [...to],
      priority: urgent ? 'urgent' : 'normal',
      ackRequired,
      ...(about ? { refs: { annotationId: about } } : {}),
    };
    w.submit('/messages', body, 'Message', clientId);
    setText('');
  };
  const toggle = (id: string) =>
    setTo((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else if (audience === 'direct') return new Set([id]);
      else n.add(id);
      return n;
    });
  const valid = text.trim() && (audience === 'all' || (audience === 'direct' ? to.size === 1 : to.size >= 2));

  const sending = w.pending.filter((p) => p.path === '/messages' && !w.view.messages.some((m) => m.messageId === p.key));

  return (
    <section className="panel" aria-label="Messages">
      {!w.ended && (
        <div className="compose" data-testid={TESTIDS.messageCompose}>
          <div className="form-row">
            <select aria-label="Send to" data-testid={TESTIDS.messageAudience} value={audience} onChange={(e) => (setAudience(e.target.value as MessageAudience), setTo(new Set()))}>
              <option value="all">Everyone</option>
              <option value="direct">One person</option>
              <option value="group">A group</option>
            </select>
            {liveAnnotations.length > 0 && (
              <select aria-label="About" data-testid={TESTIDS.messageAbout} value={about} onChange={(e) => setAbout(e.target.value)}>
                <option value="">About…</option>
                {liveAnnotations.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.current.label}
                  </option>
                ))}
              </select>
            )}
          </div>
          {audience !== 'all' && (
            <div className="recipients" role="group" aria-label="Recipients">
              {others.map((p) => (
                <label key={p.id} className="chip">
                  <input type="checkbox" data-testid={`recipient-${p.id}`} checked={to.has(p.id)} onChange={() => toggle(p.id)} /> {p.name}
                </label>
              ))}
            </div>
          )}
          <textarea aria-label="Message" data-testid={TESTIDS.messageText} value={text} maxLength={1000} rows={2} onChange={(e) => setText(e.target.value)} />
          <div className="form-row">
            <label className="chip">
              <input type="checkbox" data-testid={TESTIDS.messageUrgent} checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> Urgent
            </label>
            <label className="chip">
              <input type="checkbox" data-testid={TESTIDS.messageAck} checked={ackRequired} onChange={(e) => setAckRequired(e.target.checked)} /> Ask to acknowledge
            </label>
            <button className="btn btn-small btn-primary" disabled={!valid} onClick={send} data-testid={TESTIDS.messageSend}>
              Send
            </button>
          </div>
        </div>
      )}
      {w.rejected && (
        <p className="form-error" role="alert">
          {w.rejected}
        </p>
      )}
      <ul className="feed" data-testid={TESTIDS.messageList}>
        {w.view.messages.map((m) => (
          <MessageRow key={m.messageId} m={m} />
        ))}
        {sending.map((p) => {
          const b = p.body as Partial<MessagePayload>;
          return (
            <li key={p.key} className="feed-row pending" data-testid={`message-row-${p.key}`} data-status="sending">
              <span className="muted">You · sending…</span> {b.text}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MessageRow({ m }: { m: MessageView }) {
  const w = useWorkspace();
  const mine = m.from === w.selfId;
  const expected = expectedRecipients(m, w.view);
  const delivered = expected.filter((id) => m.delivered[id]).length;
  const acked = expected.filter((id) => m.acknowledged[id]).length;
  const mustAck = !mine && m.ackRequired && isRecipient(m, w.selfId) && !m.acknowledged[w.selfId];
  const to = m.audience === 'all' ? 'everyone' : m.recipients.map(w.name).join(', ');
  const ref = m.refs?.annotationId ? w.view.annotations.find((a) => a.id === m.refs!.annotationId) : undefined;
  return (
    <li
      className={`feed-row ${m.priority === 'urgent' ? 'urgent' : ''}`}
      data-testid={`message-row-${m.messageId}`}
      data-status="sent"
      data-from={w.name(m.from)}
      data-delivered={delivered}
      data-acknowledged={acked}
      data-expected={expected.length}
    >
      <div className="muted">
        {mine ? 'You' : w.name(m.from)} → {to} · {new Date(m.ts).toLocaleTimeString()}
        {m.priority === 'urgent' ? ' · URGENT' : ''}
      </div>
      <div>{m.text}</div>
      {ref && <div className="muted">About: {ref.current.label}</div>}
      {mine && (
        <div className="muted" data-testid={`message-status-${m.messageId}`}>
          Delivered {delivered}/{expected.length}
          {m.ackRequired ? ` · Acknowledged ${acked}/${expected.length}` : ''}
          {expected.length > delivered ? ` · waiting for ${expected.filter((id) => !m.delivered[id]).map(w.name).join(', ')}` : ''}
        </div>
      )}
      {mustAck && !w.ended && (
        <button
          className="btn btn-small"
          data-testid={`ack-${m.messageId}`}
          onClick={() => w.submit('/receipts', { messageId: m.messageId, kind: 'acknowledged' }, 'Acknowledgement', `rcpt:${m.messageId}:acknowledged`)}
        >
          Acknowledge
        </button>
      )}
      {!mine && m.acknowledged[w.selfId] && <div className="muted">You acknowledged</div>}
    </li>
  );
}

/** PRD §6.4 "hands full, eyes busy": an urgent message is impossible to miss and one tap to acknowledge. */
export function UrgentBanner() {
  const w = useWorkspace();
  const open = w.view.messages.filter((m) => m.priority === 'urgent' && isRecipient(m, w.selfId) && !m.acknowledged[w.selfId]);
  if (w.ended || open.length === 0) return null;
  const m = open[0];
  return (
    <div className="banner banner-urgent" role="alert" data-testid={TESTIDS.urgentBanner} data-message-id={m.messageId}>
      <strong>URGENT from {w.name(m.from)}:</strong> {m.text}
      <button
        className="btn btn-danger"
        data-testid={TESTIDS.urgentAck}
        onClick={() => w.submit('/receipts', { messageId: m.messageId, kind: 'acknowledged' }, 'Acknowledgement', `rcpt:${m.messageId}:acknowledged`)}
      >
        Acknowledge
      </button>
      {open.length > 1 && <span className="muted"> +{open.length - 1} more</span>}
    </div>
  );
}
