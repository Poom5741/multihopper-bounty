/**
 * 01-flow-order.ts — API call sequence validation tests
 *
 * The Multihopper API requires strict endpoint ordering:
 *   POST /transfers → POST /transfers/:id/prepare → POST /transfers/:id/confirm-broadcast
 *
 * This test harness verifies that out-of-sequence calls are rejected
 * with appropriate error codes rather than silently succeeding or
 * producing confusing states.
 *
 * Run: tsx src/test-cases/01-flow-order.ts
 */

import { createApiClient, defaultTransferParams, generateIdempotencyKey, API_BASE_URL, API_KEY, type ApiError } from '../utils.js';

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

/** Returns { errorCode, message } from an error or crash info */
function errorSummary(err: unknown): { code: string; msg: string } {
  const apiErr = err as ApiError;
  return {
    code: apiErr.errorCode || 'CRASH',
    msg: apiErr.message || String(err),
  };
}

/* ------------------------------------------------------------------ */
/*  Test: prepareBeforeCreate — skip creation, go straight to prepare  */
/* ------------------------------------------------------------------ */

async function testPrepareBeforeCreate(): Promise<TestResult> {
  const name = 'prepareBeforeCreate';
  const description = 'Call POST /transfers/:id/prepare with a non-existent transfer ID';

  const fakeId = 'nonexistent-' + Date.now();
  try {
    await api().prepareTransfer(fakeId, generateIdempotencyKey());
    return { name, description, verdict: 'UNEXPECTED', detail: 'Request succeeded (should have failed)' };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    const verdict = code !== 'CRASH' ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] ${verdict} — ${code}: ${msg}`);
    return { name, description, verdict, detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: confirmBeforePrepare — skip prepare, go to confirm-broadcast */
/* ------------------------------------------------------------------ */

async function testConfirmBeforePrepare(): Promise<TestResult> {
  const name = 'confirmBeforePrepare';
  const description = 'Create transfer, then call confirm-broadcast WITHOUT preparing first';

  const c = api();

  const transfer = await c.createTransfer(
    defaultTransferParams(),
    generateIdempotencyKey(),
  );

  console.log(`[${name}] Created transfer ${transfer.id}, skipping prepare...`);

  try {
    await c.confirmBroadcast(
      transfer.id,
      { signedTransaction: 'fake_tx', txType: 'keeperFunding' },
      generateIdempotencyKey(),
    );
    return { name, description, verdict: 'UNEXPECTED', detail: 'confirm-broadcast succeeded without prepare' };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    const verdict = code !== 'CRASH' ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] ${verdict} — ${code}: ${msg}`);
    return { name, description, verdict, detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: getBeforeCreate — skip creation, go direct to GET           */
/* ------------------------------------------------------------------ */

async function testGetBeforeCreate(): Promise<TestResult> {
  const name = 'getBeforeCreate';
  const description = 'Call GET /transfers/:id with a non-existent transfer ID';

  const fakeId = 'nonexistent-' + Date.now();
  try {
    await api().getTransfer(fakeId);
    return { name, description, verdict: 'UNEXPECTED', detail: 'GET succeeded for non-existent transfer' };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    const verdict = code !== 'CRASH' ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] ${verdict} — ${code}: ${msg}`);
    return { name, description, verdict, detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: doubleCreate — same params, different idempotency keys      */
/* ------------------------------------------------------------------ */

async function testDoubleCreate(): Promise<TestResult> {
  const name = 'doubleCreate';
  const description = 'Create two transfers with same params but different idempotency keys — should both succeed (different keys)';

  const c = api();
  const baseParams = defaultTransferParams();

  const t1 = await c.createTransfer(baseParams, generateIdempotencyKey());
  const t2 = await c.createTransfer(baseParams, generateIdempotencyKey());

  const verdict = t1.id !== t2.id ? 'PASS' : 'UNEXPECTED';
  console.log(`[${name}] Transfer 1: ${t1.id}, Transfer 2: ${t2.id}`);
  console.log(`[${name}] ${verdict}`);
  return {
    name, description, verdict,
    detail: verdict === 'PASS' ? `Two distinct transfers: ${t1.id}, ${t2.id}` : 'IDs collided',
  };
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  console.log('=== 01-flow-order.ts — API Call Sequence Validation ===');
  console.log(`API: ${API_BASE_URL}`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const results: TestResult[] = [];

  const tests: Array<{ name: string; fn: () => Promise<TestResult> }> = [
    { name: 'prepareBeforeCreate', fn: testPrepareBeforeCreate },
    { name: 'confirmBeforePrepare', fn: testConfirmBeforePrepare },
    { name: 'getBeforeCreate', fn: testGetBeforeCreate },
    { name: 'doubleCreate', fn: testDoubleCreate },
  ];

  for (const { name, fn } of tests) {
    try {
      const result = await fn();
      results.push(result);
    } catch (err: unknown) {
      const { code, msg } = errorSummary(err);
      console.error(`[${name}] CRASH — ${code}: ${msg}`);
      results.push({ name, description: 'Unexpected exception', verdict: 'UNEXPECTED', detail: `${code}: ${msg}` });
    }
  }

  /* ---- Summary ---- */
  console.log('\n\n=== SUMMARY ===');
  console.log('─'.repeat(80));
  console.log('Test'.padEnd(26) + 'Verdict'.padEnd(14) + 'Detail');
  console.log('─'.repeat(80));
  for (const r of results) {
    console.log(r.name.padEnd(26) + r.verdict.padEnd(14) + r.detail.slice(0, 50));
  }
  console.log('─'.repeat(80));

  const passed = results.filter(r => r.verdict === 'PASS').length;
  const failed = results.filter(r => r.verdict === 'FAIL').length;
  const unexpected = results.filter(r => r.verdict === 'UNEXPECTED').length;
  console.log(`Total: ${results.length} | PASS: ${passed} | FAIL: ${failed} | UNEXPECTED: ${unexpected}`);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
