/**
 * Generates an operator key. Prints the key ONCE (give it to the operator) and the line to add to OPERATOR_KEYS
 * (server-side config, e.g. the git-ignored .env). Only the hash is ever stored.
 *
 *   npm run operator-key -w backend -- --org flytbase [--id ops-1] [--expires 2026-12-31]
 */
import { randomBytes } from 'node:crypto';
import { hashOperatorKey } from '../src/operator/auth.js';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const org = arg('org') ?? 'flytbase';
const id = arg('id') ?? `op-${randomBytes(3).toString('hex')}`;
const expires = arg('expires');
if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) throw new Error('--expires must be YYYY-MM-DD');
const key = `opk_${randomBytes(32).toString('base64url')}`;
const entry = [id, org, hashOperatorKey(key), expires].filter(Boolean).join(':');
console.log(`Operator key (shown once, give it to the operator):\n  ${key}\n`);
console.log(`Add to OPERATOR_KEYS (entries separated by ';'):\n  ${entry}`);
