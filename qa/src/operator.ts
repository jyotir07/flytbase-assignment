/**
 * Operator credential for test scripts that drive the simulator through the control API (the oracle).
 * The key comes from the environment (QA_OPERATOR_KEY), never from source; only a short-lived session is used.
 */
export async function operatorAuthHeader(api: string): Promise<{ authorization: string }> {
  const key = process.env.QA_OPERATOR_KEY;
  if (!key) throw new Error('QA_OPERATOR_KEY is not set: generate one with `npm run operator-key -w backend` and add its hash to OPERATOR_KEYS');
  const res = await fetch(`${api}/api/operator/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
  if (!res.ok) throw new Error(`operator sign-in failed: ${res.status}`);
  const { token } = (await res.json()) as { token: string };
  return { authorization: `Bearer ${token}` };
}

/** Signs in through the cockpit's operator form, as a real owner does before starting an incident. */
export async function signInOperatorUi(page: import('playwright').Page, app: string): Promise<void> {
  const key = process.env.QA_OPERATOR_KEY;
  if (!key) throw new Error('QA_OPERATOR_KEY is not set');
  await page.goto(`${app}/`, { waitUntil: 'commit', timeout: 120_000 });
  await page.getByTestId('operator-key').fill(key);
  await page.getByTestId('operator-sign-in').click();
  await page.getByTestId('socket-status').waitFor({ timeout: 120_000 });
}
