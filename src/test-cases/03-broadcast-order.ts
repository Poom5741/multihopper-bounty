/**
 * 03-broadcast-order.ts — Two-step confirm-broadcast ordering tests
 *
 * The Multihopper API requires confirm-broadcast to be called TWICE
 * in strict order: first with txType="keeperFunding", then with
 * txType="remaining". This test verifies the API rejects wrong ordering.
 *
 * Run: tsx src/test-cases/03-broadcast-order.ts
 */

import { createApiClient, defaultTransferParams, createKeypair, signTransaction, generateIdempotencyKey, API_BASE_URL, API_KEY, type ApiError, type PrepareResponse, type TransferResponse } from '../utils.js';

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

async function createAndPrepare(): Promise<{
  transferId: string;
  unsignedTx: string;
  signer: ReturnType<typeof createKeypair>;
}> {
  const c = api();
  const sender = createKeypair();

  const params = defaultTransferParams({ keypair: sender });
  const transfer: TransferResponse = await c.createTransfer(params, generateIdempotencyKey());

  const prepared: PrepareResponse = await c.prepareTransfer(transfer.id, generateIdempotencyKey());
  return { transferId: String(transfer.id), unsignedTx: prepared.unsignedSerializedTransaction, signer: sender };
}

/** Properly sign the unsigned tx and submit with given txType */
async function submitSigned(
  c: ReturnType<typeof api>,
  transferId: string,
  unsignedTx: string,
  signer: ReturnType<typeof createKeypair>,
  txType: 'keeperFunding' | 'remaining',
): Promise<{ accepted: boolean; detail: string }> {
  const signed = signTransaction(unsignedTx, signer);
  try {
    const result = await c.confirmBroadcast(transferId, { signedTransaction: signed, txType }, generateIdempotencyKey());
    return { accepted: true, detail: `status=${result.status}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    return { accepted: false, detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: remainingBeforeKeeper — submit remaining first              */
/* ------------------------------------------------------------------ */

async function testRemainingBeforeKeeper(): Promise<TestResult> {
  const name = 'remainingBeforeKeeper';
  const description = 'Submit confirm-broadcast with txType="remaining" before keeperFunding';

  const { transferId, unsignedTx, signer } = await createAndPrepare();
  const c = api();

  console.log(`[${name}] Transfer ${transferId} prepared. Submitting "remaining" first...`);

  const { accepted, detail } = await submitSigned(c, transferId, unsignedTx, signer, 'remaining');
  const verdict = accepted ? 'UNEXPECTED' : 'PASS';
  console.log(`[${name}] ${verdict} — accepted=${accepted} | ${detail}`);
  return { name, description, verdict, detail };
}

/* ------------------------------------------------------------------ */
/*  Test: keeperFundingTwice — submit keeperFunding twice             */
/* ------------------------------------------------------------------ */

async function testKeeperFundingTwice(): Promise<TestResult> {
  const name = 'keeperFundingTwice';
  const description = 'Submit keeperFunding, then submit keeperFunding again (same tx)';

  const { transferId, unsignedTx, signer } = await createAndPrepare();
  const c = api();

  console.log(`[${name}] Transfer ${transferId} prepared. Submitting keeperFunding (1st)...`);
  const first = await submitSigned(c, transferId, unsignedTx, signer, 'keeperFunding');
  console.log(`[${name}] 1st submission: accepted=${first.accepted} | ${first.detail}`);

  if (!first.accepted) {
    return { name, description, verdict: 'FAIL', detail: `First keeperFunding rejected: ${first.detail} — cannot test double-submit` };
  }

  console.log(`[${name}] Submitting keeperFunding (2nd — attempt duplicate)...`);
  const second = await submitSigned(c, transferId, unsignedTx, signer, 'keeperFunding');
  const verdict = second.accepted ? 'UNEXPECTED' : 'PASS';
  console.log(`[${name}] 2nd submission: accepted=${second.accepted} | ${second.detail}`);
  console.log(`[${name}] ${verdict}`);
  return { name, description, verdict, detail: `1st: ${first.detail} | 2nd: ${second.detail}` };
}

/* ------------------------------------------------------------------ */
/*  Test: correctOrder — verify the happy path works                  */
/* ------------------------------------------------------------------ */

async function testCorrectOrder(): Promise<TestResult> {
  const name = 'correctOrder';
  const description = 'Submit keeperFunding first, then remaining — verify success';

  const { transferId, unsignedTx, signer } = await createAndPrepare();
  const c = api();

  console.log(`[${name}] Transfer ${transferId} prepared. Submitting keeperFunding...`);
  const first = await submitSigned(c, transferId, unsignedTx, signer, 'keeperFunding');
  console.log(`[${name}] keeperFunding: accepted=${first.accepted} | ${first.detail}`);

  if (!first.accepted) {
    return { name, description, verdict: 'FAIL', detail: `keeperFunding rejected: ${first.detail}` };
  }

  console.log(`[${name}] Submitting remaining...`);
  const second = await submitSigned(c, transferId, unsignedTx, signer, 'remaining');
  const verdict = second.accepted ? 'PASS' : 'UNEXPECTED';
  console.log(`[${name}] remaining: accepted=${second.accepted} | ${second.detail}`);
  console.log(`[${name}] ${verdict}`);
  return { name, description, verdict, detail: `keeperFunding=${first.detail} | remaining=${second.detail}` };
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  console.log('=== 03-broadcast-order.ts — Broadcast Ordering Tests ===');
  console.log(`API: ${API_BASE_URL}`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const results: TestResult[] = [];
  const testFns: Array<() => Promise<TestResult>> = [
    testCorrectOrder,
    testRemainingBeforeKeeper,
    testKeeperFundingTwice,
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
  console.log('Test'.padEnd(28) + 'Verdict'.padEnd(14) + 'Detail');
  console.log('─'.repeat(80));
  for (const r of results) console.log(r.name.padEnd(28) + r.verdict.padEnd(14) + r.detail.slice(0, 50));
  console.log('─'.repeat(80));

  const passed = results.filter(r => r.verdict === 'PASS').length;
  const failed = results.filter(r => r.verdict === 'FAIL').length;
  const unexpected = results.filter(r => r.verdict === 'UNEXPECTED').length;
  console.log(`Total: ${results.length} | PASS: ${passed} | FAIL: ${failed} | UNEXPECTED: ${unexpected}`);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
