/**
 * 04-idempotency.ts — Idempotency-Key edge-case tests
 *
 * All POST mutations require an Idempotency-Key (UUID) header.
 * Tests:
 *   a. Same key on same create → should return existing transfer (MH_071 or similar)
 *   b. Same key on different create params → should reject or return original
 *   c. Missing Idempotency-Key → should reject
 *   d. Invalid (non-UUID) Idempotency-Key → should reject
 *   e. Same key on prepare twice → should be idempotent
 *
 * Run: tsx src/test-cases/04-idempotency.ts
 */

import { createApiClient, defaultTransferParams, generateIdempotencyKey, API_BASE_URL, API_KEY, type ApiError, type TransferParams, type TransferResponse } from '../utils.js';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface TestResult {
  name: string;
  description: string;
  verdict: 'PASS' | 'FAIL' | 'UNEXPECTED';
  detail: string;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function api() { return createApiClient(API_BASE_URL, API_KEY); }

function errorSummary(err: unknown): { code: string; msg: string } {
  const apiErr = err as ApiError;
  return { code: apiErr.errorCode || 'CRASH', msg: apiErr.message || String(err) };
}

function makeParams(amount = 1000000): TransferParams {
  return defaultTransferParams({ amount });
}

/* ------------------------------------------------------------------ */
/*  Test: sameKeySameParams — idempotent create                       */
/* ------------------------------------------------------------------ */

async function testSameKeySameParams(): Promise<TestResult> {
  const name = 'sameKeySameParams';
  const description = 'Call createTransfer twice with the SAME idempotency key and SAME params';

  const key = generateIdempotencyKey();
  const params = makeParams();
  const c = api();

  console.log(`[${name}] Idempotency-Key: ${key}`);
  const t1: TransferResponse = await c.createTransfer(params, key);
  console.log(`[${name}] 1st call: id=${t1.id}, state=${t1.state}`);

  try {
    const t2: TransferResponse = await c.createTransfer(params, key);
    const verdict = t1.id === t2.id ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] 2nd call: id=${t2.id}, state=${t2.state}`);
    console.log(`[${name}] ${verdict} — ${t1.id === t2.id ? 'IDs match (idempotent)' : 'IDs differ (not idempotent)'}`);
    return { name, description, verdict, detail: `id1=${t1.id}, id2=${t2.id}${t1.id === t2.id ? ' (MATCH)' : ' (DIFFER)'}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    // If the API rejects duplicate instead of being idempotent, note that
    const verdict = code.startsWith('MH_') ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] 2nd call REJECTED: ${code}: ${msg}`);
    console.log(`[${name}] ${verdict} — API returned ${code} for duplicate`);
    return { name, description, verdict, detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: sameKeyDifferentParams — key reused with changed params    */
/* ------------------------------------------------------------------ */

async function testSameKeyDifferentParams(): Promise<TestResult> {
  const name = 'sameKeyDifferentParams';
  const description = 'Call createTransfer with same idempotency key but DIFFERENT params';

  const key = generateIdempotencyKey();
  const c = api();

  const t1: TransferResponse = await c.createTransfer(makeParams(1000000), key);
  console.log(`[${name}] 1st call: id=${t1.id} (amount=1000000)`);

  try {
    const t2: TransferResponse = await c.createTransfer(makeParams(2000000), key);
    // If it returns the first transfer's id (ignoring changed params), that's the correct idempotency behavior
    const verdict = t1.id === t2.id ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] 2nd call: id=${t2.id} (amount=2000000)`);
    console.log(`[${name}] ${verdict} — ${t1.id === t2.id ? 'returned original (idempotent ignored params)' : 'created new (params mismatch broke idempotency)'}`);
    return { name, description, verdict, detail: `id1=${t1.id}, id2=${t2.id}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    const verdict = code.startsWith('MH_') ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] 2nd call REJECTED: ${code}: ${msg}`);
    return { name, description, verdict, detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: missingKey — no Idempotency-Key header                      */
/* ------------------------------------------------------------------ */

async function testMissingKey(): Promise<TestResult> {
  const name = 'missingKey';
  const description = 'Call createTransfer via direct fetch WITHOUT an Idempotency-Key header';

  const params = makeParams();
  try {
    const response = await fetch(`${API_BASE_URL}/transfers`, {
      method: 'POST',
      headers: {
        'x-api-key': API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as Record<string, unknown>;
      const code = String(body.errorCode || `HTTP_${response.status}`);
      const msg = String(body.message || response.statusText);
      console.log(`[${name}] REJECTED: ${code}: ${msg}`);
      return {
        name, description,
        verdict: code.startsWith('MH_') || response.status >= 400 ? 'PASS' : 'UNEXPECTED',
        detail: `${code}: ${msg}`,
      };
    }

    const data = await response.json() as Record<string, unknown>;
    console.log(`[${name}] UNEXPECTED success: id=${data.id}`);
    return { name, description, verdict: 'UNEXPECTED', detail: `Succeeded without Idempotency-Key: id=${data.id}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    console.log(`[${name}] NETWORK ERROR: ${code}: ${msg}`);
    return { name, description, verdict: 'UNEXPECTED', detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: invalidKeyFormat — non-UUID idempotency key                 */
/* ------------------------------------------------------------------ */

async function testInvalidKeyFormat(): Promise<TestResult> {
  const name = 'invalidKeyFormat';
  const description = 'Use a non-UUID string as Idempotency-Key';

  const params = makeParams();
  try {
    const response = await fetch(`${API_BASE_URL}/transfers`, {
      method: 'POST',
      headers: {
        'x-api-key': API_KEY,
        'Idempotency-Key': 'not-a-valid-uuid',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as Record<string, unknown>;
      const code = String(body.errorCode || `HTTP_${response.status}`);
      const msg = String(body.message || response.statusText);
      console.log(`[${name}] REJECTED: ${code}: ${msg}`);
      return {
        name, description,
        verdict: response.status >= 400 ? 'PASS' : 'UNEXPECTED',
        detail: `${code}: ${msg}`,
      };
    }

    const data = await response.json() as Record<string, unknown>;
    console.log(`[${name}] UNEXPECTED success: id=${data.id}`);
    return { name, description, verdict: 'UNEXPECTED', detail: `Succeeded with bad key: id=${data.id}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    return { name, description, verdict: 'UNEXPECTED', detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: sameKeyOnPrepare — prepare idempotency                     */
/* ------------------------------------------------------------------ */

async function testSameKeyOnPrepare(): Promise<TestResult> {
  const name = 'sameKeyOnPrepare';
  const description = 'Call prepareTransfer twice with same idempotency key';

  const c = api();
  const params = makeParams();
  const createKey = generateIdempotencyKey();
  const prepareKey = generateIdempotencyKey();

  const transfer = await c.createTransfer(params, createKey);
  console.log(`[${name}] Transfer created: ${transfer.id}`);

  const p1 = await c.prepareTransfer(transfer.id, prepareKey);
  console.log(`[${name}] 1st prepare: OK`);

  try {
    const p2 = await c.prepareTransfer(transfer.id, prepareKey);
    const sameTx = p1.unsignedSerializedTransaction === p2.unsignedSerializedTransaction;
    const verdict = sameTx ? 'PASS' : 'FAIL';
    console.log(`[${name}] 2nd prepare: ${sameTx ? 'same tx (idempotent)' : 'different tx (not idempotent)'}`);
    console.log(`[${name}] ${verdict}`);
    return { name, description, verdict, detail: `t1==t2: ${sameTx}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    console.log(`[${name}] 2nd prepare REJECTED: ${code}: ${msg}`);
    return { name, description, verdict: 'UNEXPECTED', detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  console.log('=== 04-idempotency.ts — Idempotency-Key Edge Cases ===');
  console.log(`API: ${API_BASE_URL}`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const results: TestResult[] = [];
  const testFns: Array<() => Promise<TestResult>> = [
    testSameKeySameParams,
    testSameKeyDifferentParams,
    testMissingKey,
    testInvalidKeyFormat,
    testSameKeyOnPrepare,
  ];

  for (const fn of testFns) {
    try {
      results.push(await fn());
    } catch (err: unknown) {
      const { code, msg } = errorSummary(err);
      console.error(`CRASH — ${code}: ${msg}`);
      results.push({ name: fn.name, description: 'Threw exception', verdict: 'UNEXPECTED', detail: `${code}: ${msg}` });
    }
  }

  console.log('\n\n=== SUMMARY ===');
  console.log('─'.repeat(80));
  console.log('Test'.padEnd(30) + 'Verdict'.padEnd(14) + 'Detail');
  console.log('─'.repeat(80));
  for (const r of results) console.log(r.name.padEnd(30) + r.verdict.padEnd(14) + r.detail.slice(0, 50));
  console.log('─'.repeat(80));

  const passed = results.filter(r => r.verdict === 'PASS').length;
  const failed = results.filter(r => r.verdict === 'FAIL').length;
  const unexpected = results.filter(r => r.verdict === 'UNEXPECTED').length;
  console.log(`Total: ${results.length} | PASS: ${passed} | FAIL: ${failed} | UNEXPECTED: ${unexpected}`);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
