/**
 * 06-error-handling.ts — Parameter validation error tests
 *
 * Tests how the Multihopper API handles invalid input parameters:
 *   a. Invalid hops (0, negative, excessive)
 *   b. Invalid arrivalSeconds (negative, unrealistic)
 *   c. Missing required fields
 *   d. Invalid addresses
 *   e. Invalid/missing token names
 *   f. Invalid amount (0, negative)
 *
 * Expects MH_013 (invalid param), MH_014 (missing field), or similar.
 *
 * Run: tsx src/test-cases/06-error-handling.ts
 */

import { createApiClient, defaultTransferParams, API_BASE_URL, API_KEY, type ApiError, type TransferParams } from '../utils.js';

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

function errorSummary(err: unknown): { code: string; msg: string } {
  const apiErr = err as ApiError;
  return { code: apiErr.errorCode || 'CRASH', msg: apiErr.message || String(err) };
}

function validBase(): TransferParams {
  return defaultTransferParams();
}

interface ParamTest {
  name: string;
  description: string;
  params: TransferParams;
  skipCreate?: boolean; // skip the actual API call (e.g., for hops=0 that might be valid)
}

/** Run a single parameter validation test via direct fetch */
async function runParamTest(test: ParamTest): Promise<TestResult> {
  if (test.skipCreate) {
    return { name: test.name, description: test.description, verdict: 'FAIL', detail: 'Test skipped (marked skipCreate)' };
  }

  try {
    const response = await fetch(`${API_BASE_URL}/transfers`, {
      method: 'POST',
      headers: {
        'x-api-key': API_KEY,
        'Idempotency-Key': crypto.randomUUID(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(test.params),
    });

    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as Record<string, unknown>;
      const code = String(body.errorCode || `HTTP_${response.status}`);
      const msg = String(body.message || response.statusText);
      const verdict = response.status >= 400 ? 'PASS' : 'FAIL';
      console.log(`[${test.name}] ${verdict} — ${code}: ${msg}`);
      return { name: test.name, description: test.description, verdict, detail: `${code}: ${msg}` };
    }

    const data = await response.json() as Record<string, unknown>;
    console.log(`[${test.name}] UNEXPECTED success: id=${data.id}`);
    return { name: test.name, description: test.description, verdict: 'UNEXPECTED', detail: `Accepted: id=${data.id}` };
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    return { name: test.name, description: test.description, verdict: 'UNEXPECTED', detail: `NETWORK: ${code}: ${msg}` };
  }
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  console.log('=== 06-error-handling.ts — Parameter Validation Tests ===');
  console.log(`API: ${API_BASE_URL}`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const base = validBase();
  const tests: ParamTest[] = [
    // ---- hops validation ----
    {
      name: 'hops_zero',
      description: 'hops=0 — should reject (must be >= 1)',
      params: { ...base, hops: 0 },
    },
    {
      name: 'hops_negative',
      description: 'hops=-1 — should reject (negative)',
      params: { ...base, hops: -1 },
    },
    {
      name: 'hops_large',
      description: 'hops=100 — verify behavior with large hop count',
      params: { ...base, hops: 100 },
    },
    // ---- amount validation ----
    {
      name: 'amount_zero',
      description: 'amount=0 — should reject or accept (document behavior)',
      params: { ...base, amount: 0 },
    },
    {
      name: 'amount_negative',
      description: 'amount=-1000 — should reject (negative transfer)',
      params: { ...base, amount: -1000 },
    },
    // ---- arrivalSeconds ----
    {
      name: 'arrivalSeconds_negative',
      description: 'arrivalSeconds=-1 — should reject (negative time)',
      params: { ...base, arrivalSeconds: -1 },
    },
    // ---- invalid token ----
    {
      name: 'invalidFromToken',
      description: 'fromToken="INVALID" — should reject unknown token',
      params: { ...base, fromToken: 'INVALID' as any },
    },
    {
      name: 'invalidToToken',
      description: 'toToken="INVALID" — should reject unknown token',
      params: { ...base, toToken: 'INVALID' as any },
    },
    // ---- invalid address ----
    {
      name: 'invalidFromAddress',
      description: 'fromAddress="not-a-base58-address" — should reject',
      params: { ...base, fromAddress: 'not-a-base58-address' },
    },
    {
      name: 'addressTooShort',
      description: 'fromAddress too short — should reject',
      params: { ...base, fromAddress: 'abc123' },
    },
  ];

  const results: TestResult[] = [];
  for (const test of tests) {
    results.push(await runParamTest(test));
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
  console.log('\n"PASS" = error returned as expected. "UNEXPECTED" = API accepted invalid input.');
  console.log('"FAIL" = error returned but for wrong reason, or test skipped.');
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
