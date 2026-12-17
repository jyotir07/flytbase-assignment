import { Router, type Request, type RequestHandler, type Response } from 'express';
import { IncidentError, type IncidentService, type Session } from './service.js';
import { canSee } from './socket.js';

function bearer(req: Request): string | undefined {
  const h = req.get('authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7) : undefined;
}

/** `operatorOnly` guards incident creation: only an authenticated operator opens an incident; joining needs just the link. */
export function incidentRouter(service: IncidentService, operatorOnly: RequestHandler): Router {
  const r = Router();

  const handle = (res: Response, fn: () => unknown, status = 200) => {
    try {
      res.status(status).json(fn() ?? { ok: true });
    } catch (e) {
      if (e instanceof IncidentError) return void res.status(e.status).json({ error: e.message });
      console.error('[incidents]', e);
      res.status(500).json({ error: 'internal error' });
    }
  };

  const session = (req: Request): Session => service.authenticate(req.params.id, bearer(req));

  r.post('/', operatorOnly, (req, res) => handle(res, () => service.create(req.body, { operatorKeyId: res.locals.operator.keyId }), 201));
  r.post('/:id/join', (req, res) => handle(res, () => service.join(req.params.id, req.body)));

  // Reads stay available after the incident ends: that is the read-only record.
  r.get('/:id/state', (req, res) => handle(res, () => service.viewFor(req.params.id, session(req).participantId)));
  r.get('/:id/verify', (req, res) => handle(res, () => (session(req), service.verify(req.params.id))));
  r.get('/:id/events', (req, res) =>
    handle(res, () => {
      const s = session(req);
      const since = Math.max(0, Number(req.query.since ?? 0) || 0);
      return { events: service.eventsSince(req.params.id, since).filter((e) => canSee(e, s.participantId)) };
    })
  );

  r.post('/:id/leave', (req, res) => handle(res, () => service.leave(session(req))));
  r.post('/:id/end', (req, res) => handle(res, () => service.end(session(req))));
  r.post('/:id/location', (req, res) => handle(res, () => service.relocate(session(req), req.body)));
  r.post('/:id/messages', (req, res) => handle(res, () => service.postMessage(session(req), req.body), 201));
  r.post('/:id/receipts', (req, res) => handle(res, () => service.postReceipt(session(req), req.body), 201));
  r.post('/:id/observations', (req, res) => handle(res, () => service.postObservation(session(req), req.body), 201));
  r.post('/:id/annotations', (req, res) => handle(res, () => service.createAnnotation(session(req), req.body), 201));
  r.post('/:id/annotations/:aid/revise', (req, res) => handle(res, () => service.reviseAnnotation(session(req), req.params.aid, req.body), 201));
  r.post('/:id/annotations/:aid/retire', (req, res) => handle(res, () => service.retireAnnotation(session(req), req.params.aid, req.body?.clientId), 201));
  r.post('/:id/transfer', (req, res) => handle(res, () => service.transferOwnership(session(req), req.body?.participantId)));

  return r;
}
