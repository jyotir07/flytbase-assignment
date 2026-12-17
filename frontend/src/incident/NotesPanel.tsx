import { useState } from 'react';
import { ANNOTATION_CATEGORIES } from '@cockpit/protocol';
import type { AnnotationCategory, AnnotationShape, AnnotationView } from '@cockpit/protocol';
import { useDrawStore } from '../map/draw.store';
import { useTelemetryStore } from '../store/telemetry.store';
import { TESTIDS } from '../testids';
import { newId, useWorkspace } from './workspace';
import { injected } from '../injected';

const CATEGORY_LABEL: Record<AnnotationCategory, string> = { hazard: 'Hazard', no_go: 'No-go area', staging: 'Staging point', search: 'Search sector', note: 'Note' };

/** "lat, lon" per line → [lon, lat] pairs; null if any line does not parse. */
export function parseCoordinates(text: string): Array<[number, number]> | null {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const out: Array<[number, number]> = [];
  for (const l of lines) {
    const m = /^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/.exec(l);
    if (!m) return null;
    out.push([Number(m[2]), Number(m[1])]);
  }
  return out;
}
export const formatCoordinates = (c: Array<[number, number]>) => c.map(([lon, lat]) => `${lat.toFixed(6)}, ${lon.toFixed(6)}`).join('\n');

/** FR-4.1 observations and FR-4.3 marks on the map; both keep author, time and place (FR-4.4). */
export function NotesPanel() {
  const w = useWorkspace();
  return (
    <section className="panel" aria-label="Observations and map marks">
      {!w.ended && <ObservationForm />}
      <ul className="feed" data-testid={TESTIDS.observationList}>
        {w.view.observations.map((o) => (
          <li key={o.observationId} className="feed-row" data-testid={`observation-row-${o.observationId}`} data-by={w.name(o.by)}>
            <div className="muted">
              {w.name(o.by)} · {new Date(o.ts).toLocaleTimeString()}
              {o.location ? ` · at ${o.location.latitude.toFixed(5)}, ${o.location.longitude.toFixed(5)}` : ''}
              {o.droneId ? ` · via ${o.droneId}` : ''}
            </div>
            <div>{o.text}</div>
          </li>
        ))}
      </ul>
      <AnnotationEditor />
    </section>
  );
}

function ObservationForm() {
  const w = useWorkspace();
  const [text, setText] = useState('');
  const [withLocation, setWithLocation] = useState(true);
  const [withDrone, setWithDrone] = useState(false);
  const me = w.view.participants.find((p) => p.id === w.selfId);
  const droneId = useTelemetryStore((s) => s.selectedDeviceId);
  const dronePos = useTelemetryStore((s) => (s.selectedDeviceId ? s.data[s.selectedDeviceId]?.global_position?.position : undefined));
  const submit = () => {
    const clientId = newId();
    w.submit(
      '/observations',
      {
        clientId,
        text,
        location: withLocation && me?.location ? { latitude: me.location.latitude, longitude: me.location.longitude } : null,
        droneId: withDrone && droneId ? droneId : null,
        dronePosition: withDrone && dronePos ? { latitude: dronePos.latitude, longitude: dronePos.longitude } : null,
      },
      'Observation',
      clientId,
    );
    setText('');
  };
  return (
    <div className="compose">
      <textarea aria-label="What you see" placeholder="What do you see?" data-testid={TESTIDS.observationText} rows={2} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
      <div className="form-row">
        <label className="chip">
          <input type="checkbox" data-testid={TESTIDS.observationLocation} checked={withLocation} disabled={!me?.location} onChange={(e) => setWithLocation(e.target.checked)} /> At my location
        </label>
        <label className="chip">
          <input type="checkbox" data-testid={TESTIDS.observationDrone} checked={withDrone} disabled={!droneId} onChange={(e) => setWithDrone(e.target.checked)} /> About {droneId ?? 'drone'}
        </label>
        <button className="btn btn-small btn-primary" disabled={!text.trim()} onClick={submit} data-testid={TESTIDS.observationSubmit}>
          Share
        </button>
      </div>
    </div>
  );
}

function AnnotationEditor() {
  const w = useWorkspace();
  const draw = useDrawStore();
  const [editing, setEditing] = useState<AnnotationView | null>(null);
  const [shape, setShape] = useState<AnnotationShape>('point');
  const [label, setLabel] = useState('');
  const [category, setCategory] = useState<AnnotationCategory>('hazard');
  const [coordsText, setCoordsText] = useState('');
  // Map clicks append to the typed coordinates; typing replaces them.
  const text = draw.points.length ? formatCoordinates(draw.points) : coordsText;
  const coords = parseCoordinates(text);
  const min = (editing?.shape ?? shape) === 'point' ? 1 : (editing?.shape ?? shape) === 'line' ? 2 : 3;
  const valid = !!coords && coords.length >= min && ((editing?.shape ?? shape) !== 'point' || coords.length === 1) && label.trim();

  const reset = () => {
    setEditing(null);
    setLabel('');
    setCoordsText('');
    draw.clear();
  };
  const save = () => {
    const clientId = newId();
    if (editing) w.submit(`/annotations/${editing.id}/revise`, { clientId, coordinates: coords, label, category }, 'Mark change', clientId);
    else w.submit('/annotations', { clientId, shape, coordinates: coords, label, category }, 'Mark', clientId);
    // Injected bug 'double-mark': the client re-sends a new mark under a fresh id, so one action places two.
    if (injected('double-mark') && !editing) {
      const body = { clientId: newId(), shape, coordinates: coords, label, category };
      setTimeout(() => w.submit('/annotations', body, 'Mark', body.clientId), 300);
    }
    reset();
  };
  const edit = (a: AnnotationView) => {
    setEditing(a);
    setLabel(a.current.label);
    setCategory(a.current.category);
    draw.clear();
    setCoordsText(formatCoordinates(a.current.coordinates));
  };

  return (
    <>
      {!w.ended && (
        <div className="compose" data-testid={TESTIDS.annotationEditor}>
          <div className="form-row">
            <select aria-label="Shape" data-testid={TESTIDS.annotationShape} value={editing?.shape ?? shape} disabled={!!editing} onChange={(e) => setShape(e.target.value as AnnotationShape)}>
              <option value="point">Point</option>
              <option value="line">Line</option>
              <option value="polygon">Area</option>
            </select>
            <select aria-label="Kind" data-testid={TESTIDS.annotationCategory} value={category} onChange={(e) => setCategory(e.target.value as AnnotationCategory)}>
              {ANNOTATION_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </select>
          </div>
          <input aria-label="Label" placeholder="Label, e.g. Tank 3" data-testid={TESTIDS.annotationLabel} value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
          <textarea
            aria-label="Coordinates, one 'latitude, longitude' per line"
            placeholder="latitude, longitude (one per line), or click the map"
            data-testid={TESTIDS.annotationCoords}
            rows={3}
            value={text}
            onChange={(e) => (draw.setPoints([]), setCoordsText(e.target.value))}
          />
          <div className="form-row">
            <button className={`btn btn-small ${draw.active ? 'btn-primary' : ''}`} data-testid={TESTIDS.annotationDraw} onClick={() => draw.setActive(!draw.active)}>
              {draw.active ? 'Stop clicking the map' : 'Click points on the map'}
            </button>
            <button className="btn btn-small btn-primary" disabled={!valid} onClick={save} data-testid={TESTIDS.annotationSubmit}>
              {editing ? `Save as version ${editing.current.version + 1}` : 'Place mark'}
            </button>
            {editing && (
              <button className="btn btn-small" onClick={reset}>
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
      <ul className="feed" data-testid={TESTIDS.annotationList}>
        {w.view.annotations.map((a) => (
          <li
            key={a.id}
            className={`feed-row ${a.retired ? 'is-left' : ''}`}
            data-testid={`annotation-row-${a.id}`}
            data-version={a.current.version}
            data-retired={a.retired ? 'yes' : 'no'}
          >
            <div>
              <strong>{a.current.label}</strong> · {CATEGORY_LABEL[a.current.category]} · {a.shape === 'polygon' ? 'area' : a.shape}
            </div>
            <div className="muted">
              v{a.current.version} by {w.name(a.current.by)} at {new Date(a.current.at).toLocaleTimeString()}
              {a.retired ? ` · removed by ${w.name(a.retired.by)}` : ''}
            </div>
            {a.superseded.map((v) => (
              <div key={v.version} className="muted superseded" data-testid={`annotation-superseded-${a.id}-${v.version}`}>
                v{v.version} by {w.name(v.by)}: no longer applies
              </div>
            ))}
            {!w.ended && !a.retired && (
              <div className="form-row">
                <button className="btn btn-small" data-testid={`annotation-edit-${a.id}`} onClick={() => edit(a)}>
                  Change
                </button>
                <button
                  className="btn btn-small"
                  data-testid={`annotation-retire-${a.id}`}
                  onClick={() => {
                    const clientId = newId();
                    w.submit(`/annotations/${a.id}/retire`, { clientId }, 'Mark removal', clientId);
                  }}
                >
                  Remove
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
