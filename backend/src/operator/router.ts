import { Router, type NextFunction, type Request, type Response } from 'express';
import { OperatorAuthError, type OperatorAuth } from './auth.js';

export function bearer(req: Request): string | undefined {
  const h = req.get('authorization') ?? '';
  return h.startsWith('Bearer ') ? h.slice(7) : undefined;
}

/** Express guard for operator-only routes. Incident session tokens are a different credential and never pass. */
export function requireOperator(auth: OperatorAuth) {
  return (req: Request, res: Response, next: NextFunction) => {
    const s = auth.verify(bearer(req));
    if (!s) return void res.status(401).json({ error: 'operator session required' });
    res.locals.operator = s;
    next();
  };
}

export function operatorRouter(auth: OperatorAuth): Router {
  const r = Router();
  r.post('/session', (req, res) => {
    try {
      res.status(201).json(auth.createSession(req.body?.key));
    } catch (e) {
      if (e instanceof OperatorAuthError) return void res.status(401).json({ error: e.message });
      throw e;
    }
  });
  r.get('/session', requireOperator(auth), (_req, res) => {
    const { org, expiresAt } = res.locals.operator;
    res.json({ org, expiresAt });
  });
  r.delete('/session', requireOperator(auth), (req, res) => {
    auth.revoke(bearer(req));
    res.json({ ok: true });
  });
  return r;
}
