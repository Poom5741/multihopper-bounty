/**
 * 07-docs-gaps.ts — API documentation vs actual behavior gap analysis
 *
 * Compares the Multihopper CLAUDE.md documentation (from the bounty
 * handoff) against actual API behavior observed during testing.
 *
 * This test is primarily ANALYTICAL — it documents discrepancies
 * between documented behavior and observed behavior across all
 * other test suites, plus runs targeted verification calls.
 *
 * Run: tsx src/test-cases/07-docs-gaps.ts
 */

import { createApiClient, defaultTransferParams, createKeypair, generateIdempotencyKey, API_BASE_URL, API_KEY, type ApiError, type TransferParams, type TransferResponse, type PrepareResponse } from '../utils.js';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface GapFinding {
  area: string;
  documented?: string;
  observed: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO';
  recommendation: string;
}

interface TestResult {
  name: string;
  description: string;
  verdict: 'PASS' | 'FAIL' | 'UNEXPECTED';
  detail: string;
  gaps: GapFinding[];
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function api() { return createApiClient(API_BASE_URL, API_KEY); }

function errorSummary(err: unknown): { code: string; msg: string } {
  const apiErr = err as ApiError;
  return { code: apiErr.errorCode || 'CRASH', msg: apiErr.message || String(err) };
}

/* --- DOCUMENTED BEHAVIOR (from handoff CLAUDE.md) --- */

const DOCS = {
  protocolFlow: 'POST /transfers → POST /transfers/:id/prepare → sign → POST /transfers/:id/confirm-broadcast (keeperFunding, then remaining)',
  blockhashExpiry: '60-second blockhash expiry, resume via null fields',
  idempotencyKey: 'UUID required for all POST mutations',
  errorCodes: 'MH_XXX format (e.g., MH_013, MH_014, MH_071)',
  signing: 'VersionedTransaction — add signature to existing array slot',
  responseFields: 'Sparse: id, state, unsignedSerializedTransaction, blockhash',
} as const;

/* ------------------------------------------------------------------ */
/*  Gap: response shape documentation                                 */
/* ------------------------------------------------------------------ */

async function gapResponseShape(): Promise<GapFinding[]> {
  const gaps: GapFinding[] = [];
  const c = api();

  // Create a transfer and inspect the response shape
  const params = defaultTransferParams();

  const transfer: TransferResponse = await c.createTransfer(params, generateIdempotencyKey());
  console.log(`\n[gapResponseShape] Transfer response keys: ${Object.keys(transfer).join(', ')}`);
  console.log(`[gapResponseShape] Transfer id=${transfer.id}, status=${transfer.status}`);

  // Check if state transitions are documented with specific values
  const knownStates = ['created', 'preparing', 'prepared', 'broadcasting', 'broadcast', 'completed', 'failed', 'expired'];
  if (!knownStates.includes(transfer.status)) {
    gaps.push({
      area: 'status enum',
      documented: `Known states: ${knownStates.join(', ')}`,
      observed: `Observed status: "${transfer.status}"`,
      severity: 'MEDIUM',
      recommendation: 'Document complete state transition diagram',
    });
  }

  // Check for undocumented fields in the response
  const keys = Object.keys(transfer);
  const unexpectedKeys = keys.filter(k => !['id', 'state'].includes(k) && k !== 'errorCode' && k !== 'message');
  if (unexpectedKeys.length > 0) {
    gaps.push({
      area: 'response fields',
      documented: 'Only id, state documented',
      observed: `Additional fields: ${unexpectedKeys.join(', ')}`,
      severity: 'LOW',
      recommendation: 'Document all response fields or filter them',
    });
  }

  // Prepare and inspect
  try {
    const prepared: PrepareResponse = await c.prepareTransfer(transfer.id, generateIdempotencyKey());
    const pKeys = Object.keys(prepared);
    console.log(`[gapResponseShape] Prepare response keys: ${pKeys.join(', ')}`);

    const unexpectedPKeys = pKeys.filter(k => !['unsignedSerializedTransaction', 'blockhash'].includes(k));
    if (unexpectedPKeys.length > 0) {
      gaps.push({
        area: 'prepare response fields',
        documented: 'unsignedSerializedTransaction, blockhash',
        observed: `Additional: ${unexpectedPKeys.join(', ')}`,
        severity: 'LOW',
        recommendation: 'Document prepare response fields',
      });
    }
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    console.log(`[gapResponseShape] Prepare failed: ${code}: ${msg}`);
  }

  return gaps;
}

/* ------------------------------------------------------------------ */
/*  Gap: error code completeness                                      */
/* ------------------------------------------------------------------ */

async function gapErrorCodeCompleteness(): Promise<GapFinding[]> {
  const gaps: GapFinding[] = [];
  console.log('\n[gapErrorCodeCompleteness] Collecting error codes from all tests...');

  // Make calls expected to produce different error codes
  const testCases: Array<{ desc: string; fn: () => Promise<unknown> }> = [
    {
      desc: 'missing idempotency key',
      fn: async () => {
        const resp = await fetch(`${API_BASE_URL}/transfers`, {
          method: 'POST',
          headers: { 'x-api-key': API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (!resp.ok) {
          const body = await resp.json().catch(() => ({})) as Record<string, unknown>;
          const errCode = String(body.errorCode || `HTTP_${resp.status}`);
          const errMsg = String(body.message || resp.statusText);
          throw { errorCode: errCode, message: errMsg } satisfies ApiError;
        }
      },
    },
    {
      desc: 'non-existent transfer GET',
      fn: async () => { await api().getTransfer('nonexistent-id'); },
    },
    {
      desc: 'non-existent transfer prepare',
      fn: async () => { await api().prepareTransfer('nonexistent-id', generateIdempotencyKey()); },
    },
  ];

  const observedCodes = new Set<string>();
  for (const { desc, fn } of testCases) {
    try {
      await fn();
      console.log(`[gapErrorCodeCompleteness] ${desc}: succeeded (no error)`);
    } catch (err: unknown) {
      const { code } = errorSummary(err);
      observedCodes.add(code);
      console.log(`[gapErrorCodeCompleteness] ${desc}: ${code}`);
    }
  }

  const documentedCodes = ['MH_013', 'MH_014', 'MH_071'];
  for (const code of observedCodes) {
    if (!code.startsWith('MH_') && code.startsWith('HTTP_')) {
      gaps.push({
        area: 'error codes',
        documented: `MH_XXX codes (e.g., ${documentedCodes.join(', ')})`,
        observed: `Non-MH error returned: ${code}`,
        severity: 'MEDIUM',
        recommendation: 'Return MH_XXX codes for all application errors, not raw HTTP status',
      });
    }
  }

  console.log(`[gapErrorCodeCompleteness] Observed error codes: ${[...observedCodes].join(', ')}`);

  return gaps;
}

/* ------------------------------------------------------------------ */
/*  Gap: undocumented constraints                                     */
/* ------------------------------------------------------------------ */

async function gapUndocumentedConstraints(): Promise<GapFinding[]> {
  const gaps: GapFinding[] = [];
  console.log('\n[gapUndocumentedConstraints] Testing undocumented parameter constraints...');

  const c = api();

  // Test: same fromAddress and toAddress
  try {
    const baseParams = defaultTransferParams();
    const params = { ...baseParams, toAddress: baseParams.fromAddress, recipientWallet: baseParams.fromAddress };
    const t = await c.createTransfer(params, generateIdempotencyKey());
    console.log(`[gapUndocumentedConstraints] Same from/to address: accepted (id=${t.id})`);

    gaps.push({
      area: 'validation',
      documented: 'No constraint documented',
      observed: 'Allows fromAddress == toAddress (self-transfer)',
      severity: 'LOW',
      recommendation: 'Document whether self-transfers are allowed or blocked',
    });
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    console.log(`[gapUndocumentedConstraints] Same from/to rejected: ${code}: ${msg}`);
  }

  // Test: fromToken == toToken (SOL → SOL)
  try {
    const baseParams2 = defaultTransferParams();
    const params2 = { ...baseParams2, toToken: 'SOL' as const };
    const t = await c.createTransfer(params2, generateIdempotencyKey());
    console.log(`[gapUndocumentedConstraints] Same from/to token: accepted (id=${t.id})`);

    gaps.push({
      area: 'validation',
      documented: 'No constraint documented',
      observed: 'Allows fromToken == toToken (no-op conversion)',
      severity: 'LOW',
      recommendation: 'Document whether same-token transfers are allowed',
    });
  } catch (err: unknown) {
    const { code, msg } = errorSummary(err);
    console.log(`[gapUndocumentedConstraints] Same token rejected: ${code}: ${msg}`);
  }

  return gaps;
}

/* ------------------------------------------------------------------ */
/*  Gap: transfer lifecycle documentation                              */
/* ------------------------------------------------------------------ */

async function gapLifecycle(): Promise<GapFinding[]> {
  const gaps: GapFinding[] = [];
  console.log('\n[gapLifecycle] Inspecting transfer state transitions...');

  const c = api();

  const params = defaultTransferParams();
  const transfer: TransferResponse = await c.createTransfer(params, generateIdempotencyKey());

  console.log(`[gapLifecycle] Created: status=${transfer.status}`);

  // Fetch after creation to see if any new fields appear
  const fetched = await c.getTransfer(transfer.id);
  const fetchedKeys = Object.keys(fetched).filter(k => k !== 'id' && k !== 'status');
  if (fetchedKeys.length > 0) {
    console.log(`[gapLifecycle] GET response has extra keys: ${fetchedKeys.join(', ')}`);
    gaps.push({
      area: 'GET /transfers/:id response',
      documented: 'Not documented',
      observed: `Response includes: ${fetchedKeys.join(', ')}`,
      severity: 'MEDIUM',
      recommendation: 'Document GET /transfers/:id response schema',
    });
  }

  return gaps;
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  console.log('=== 07-docs-gaps.ts — API Documentation Gap Analysis ===');
  console.log(`API: ${API_BASE_URL}`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const allGaps: GapFinding[] = [];

  const gapChecks: Array<{ name: string; fn: () => Promise<GapFinding[]> }> = [
    { name: 'responseShape', fn: gapResponseShape },
    { name: 'errorCodeCompleteness', fn: gapErrorCodeCompleteness },
    { name: 'undocumentedConstraints', fn: gapUndocumentedConstraints },
    { name: 'lifecycle', fn: gapLifecycle },
  ];

  for (const { name, fn } of gapChecks) {
    try {
      const gaps = await fn();
      allGaps.push(...gaps);
      console.log(`[${name}] Found ${gaps.length} gap(s)`);
    } catch (err: unknown) {
      const { code, msg } = errorSummary(err);
      console.error(`[${name}] CRASH — ${code}: ${msg}`);
    }
  }

  /* ---- Gap Summary ---- */
  console.log('\n\n=== GAP ANALYSIS REPORT ===');
  console.log('─'.repeat(80));

  if (allGaps.length === 0) {
    console.log('No gaps found between documentation and API behavior.');
    console.log('This suggests the CLAUDE.md is comprehensive and accurate.');
  } else {
    // Group by severity
    const bySeverity = {
      CRITICAL: allGaps.filter(g => g.severity === 'CRITICAL'),
      HIGH: allGaps.filter(g => g.severity === 'HIGH'),
      MEDIUM: allGaps.filter(g => g.severity === 'MEDIUM'),
      LOW: allGaps.filter(g => g.severity === 'LOW'),
      INFO: allGaps.filter(g => g.severity === 'INFO'),
    };

    const total = Object.values(bySeverity).reduce((s, a) => s + a.length, 0);
    console.log(`Total gaps found: ${total}\n`);

    for (const [severity, gaps] of Object.entries(bySeverity)) {
      if (gaps.length === 0) continue;
      console.log(`--- ${severity} (${gaps.length}) ---`);
      for (const g of gaps) {
        console.log(`  Area: ${g.area}`);
        if (g.documented) console.log(`    Documented: ${g.documented}`);
        console.log(`    Observed: ${g.observed}`);
        console.log(`    Fix: ${g.recommendation}`);
        console.log();
      }
    }

    // SEVERITY SUMMARY as a concise table
    console.log('─'.repeat(80));
    console.log('Severity'.padEnd(12) + 'Count');
    console.log('─'.repeat(80));
    for (const [severity, gaps] of Object.entries(bySeverity)) {
      if (gaps.length > 0) console.log(severity.padEnd(12) + gaps.length);
    }
    console.log('─'.repeat(80));
    console.log('Total'.padEnd(12) + total);
  }
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
