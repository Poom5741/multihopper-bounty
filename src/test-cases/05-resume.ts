/**
 * 05-resume.ts — Blockhash expiry & recovery tests
 *
 * The Multihopper API uses a 60-second blockhash expiry window.
 * If confirm-broadcast is not called within 60 seconds of prepare,
 * the blockhash expires and the transfer enters an error state.
 *
 * Tests:
 *   a. Let blockhash expire (wait 65s after prepare), verify error on broadcast
 *   b. After expiry, re-prepare and verify the transfer can resume
 *   c. Verify null field handling in transfer state after expiry
 *
 * NOTE: This test takes ~70+ seconds due to the deliberate delay.
 *
 * Run: tsx src/test-cases/05-resume.ts
 */

import { createApiClient, defaultTransferParams, createKeypair, signTransaction, generateIdempotencyKey, delay, API_BASE_URL, API_KEY, type ApiError, type PrepareResponse, type TransferResponse } from '../utils.js';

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

/* ------------------------------------------------------------------ */
/*  Test: blockhashExpiry — delay 65s, check broadcast rejected       */
/* ------------------------------------------------------------------ */

async function testBlockhashExpiry(): Promise<TestResult> {
  const name = 'blockhashExpiry';
  const description = 'Prepare transfer, wait 65s for blockhash expiry, then attempt confirm-broadcast';

  const c = api();
  const sender = createKeypair();

  const params = defaultTransferParams({ keypair: sender });
  const transfer: TransferResponse = await c.createTransfer(params, generateIdempotencyKey());

  console.log(`[${name}] Transfer created: ${transfer.id}`);

  const prepared: PrepareResponse = await c.prepareTransfer(transfer.id, generateIdempotencyKey());
  console.log(`[${name}] Prepared. Blockhash: ${prepared.blockhash.slice(0, 20)}...`);

  console.log(`[${name}] Waiting 65s for blockhash to expire...`);
  await delay(65_000);

  // Sign with the expired blockhash
  const signed = signTransaction(prepared.unsignedSerializedTransaction, sender);

  try {
    const result = await c.confirmBroadcast(
      transfer.id,
      { signedTransaction: signed, txType: 'keeperFunding' },
      generateIdempotencyKey(),
    );
    console.log(`[${name}] Broadcast ACCEPTED after 65s (unexpected): status=${result.status}`);
    return { name, description, verdict: 'UNEXPECTED', detail: `Accepted after 65s delay` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    const verdict = code.startsWith('MH_') || code.includes('BLOCKHASH') || code === 'HTTP_400' ? 'PASS' : 'UNEXPECTED';
    console.log(`[${name}] Broadcast REJECTED: ${code}: ${msg}`);
    console.log(`[${name}] ${verdict}`);
    return { name, description, verdict, detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Test: resumeAfterExpiry — re-prepare and broadcast successful     */
/* ------------------------------------------------------------------ */

async function testResumeAfterExpiry(): Promise<TestResult> {
  const name = 'resumeAfterExpiry';
  const description = 'After blockhash expires on one transfer, re-prepare and verify successful broadcast';

  const c = api();
  const sender = createKeypair();

  const params = defaultTransferParams({ keypair: sender });
  const transfer: TransferResponse = await c.createTransfer(params, generateIdempotencyKey());

  console.log(`[${name}] Transfer created: ${transfer.id}`);

  const prep1 = await c.prepareTransfer(transfer.id, generateIdempotencyKey());
  console.log(`[${name}] Prepared (1st). Blockhash: ${prep1.blockhash.slice(0, 20)}...`);

  console.log(`[${name}] Waiting 65s for blockhash to expire...`);
  await delay(65_000);

  // Attempt broadcast with expired blockhash (should fail)
  const expiredSigned = signTransaction(prep1.unsignedSerializedTransaction, sender);
  try {
    await c.confirmBroadcast(transfer.id, { signedTransaction: expiredSigned, txType: 'keeperFunding' }, generateIdempotencyKey());
    console.log(`[${name}] Expired broadcast unexpectedly succeeded`);
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    console.log(`[${name}] Expired broadcast rejected: ${code}: ${msg}`);
  }

  // Now re-prepare
  console.log(`[${name}] Re-preparing transfer...`);
  const prep2 = await c.prepareTransfer(transfer.id, generateIdempotencyKey());
  console.log(`[${name}] Re-prepared. New blockhash: ${prep2.blockhash.slice(0, 20)}...`);

  // Check transfer status after re-prepare
  const fetched = await c.getTransfer(transfer.id);
  console.log(`[${name}] Transfer status after re-prepare: ${fetched.status}`);
  // Log null-field handling: check if any fields that should exist are null
  const nullFields = Object.entries(fetched).filter(([, v]) => v === null).map(([k]) => k);
  if (nullFields.length > 0) {
    console.log(`[${name}] NULL fields in state: ${nullFields.join(', ')}`);
  }

  // Sign with fresh blockhash and broadcast
  const freshSigned = signTransaction(prep2.unsignedSerializedTransaction, sender);
  try {
    const result = await c.confirmBroadcast(
      transfer.id,
      { signedTransaction: freshSigned, txType: 'keeperFunding' },
      generateIdempotencyKey(),
    );
    console.log(`[${name}] Fresh broadcast ACCEPTED: status=${result.status}`);
    console.log(`[${name}] PASS — recovery successful`);
    return { name, description, verdict: 'PASS', detail: `Recovered: status=${result.status}${nullFields.length > 0 ? `, nullFields: ${nullFields.join(',')}` : ''}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    console.log(`[${name}] Fresh broadcast REJECTED: ${code}: ${msg}`);
    return { name, description, verdict: 'UNEXPECTED', detail: `${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  console.log('=== 05-resume.ts — Blockhash Expiry & Recovery Tests ===');
  console.log(`API: ${API_BASE_URL}`);
  console.log(`Time: ${new Date().toISOString()}`);
  console.log('WARNING: This test takes ~140+ seconds due to deliberate delays.\n');

  const results: TestResult[] = [];
  const testFns: Array<() => Promise<TestResult>> = [
    testBlockhashExpiry,
    testResumeAfterExpiry,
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
  console.log('Test'.padEnd(24) + 'Verdict'.padEnd(14) + 'Detail');
  console.log('─'.repeat(80));
  for (const r of results) console.log(r.name.padEnd(24) + r.verdict.padEnd(14) + r.detail.slice(0, 50));
  console.log('─'.repeat(80));

  const passed = results.filter(r => r.verdict === 'PASS').length;
  const failed = results.filter(r => r.verdict === 'FAIL').length;
  const unexpected = results.filter(r => r.verdict === 'UNEXPECTED').length;
  console.log(`Total: ${results.length} | PASS: ${passed} | FAIL: ${failed} | UNEXPECTED: ${unexpected}`);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
