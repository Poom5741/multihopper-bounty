/**
 * 02-signing.ts — Signature edge-case tests for the Multihopper API
 *
 * Tests how the API handles:
 *   a. Transactions signed with the wrong keypair
 *   b. Transactions with a corrupted signature byte
 *   c. Transactions where the message is modified after signing
 *   d. Unsigned transactions submitted to confirm-broadcast
 *
 * Each test creates a fresh transfer, prepares it, then exercises the
 * signing scenario. Results are logged with pass/fail/UNEXPECTED verdicts.
 *
 * Run: tsx src/test-cases/02-signing.ts
 */

import { VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import {
  createApiClient,
  defaultTransferParams,
  signTransaction,
  generateIdempotencyKey,
  createKeypair,
  API_BASE_URL,
  API_KEY,
  type ApiError,
  type PrepareResponse,
  type TransferResponse,
} from '../utils.js';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface TestResult {
  name: string;
  description: string;
  verdict: 'PASS' | 'FAIL' | 'UNEXPECTED';
  detail: string;
}

interface TransferSetup {
  transferId: string;
  unsignedTx: string;
  senderPubkey: string;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function createApi() {
  return createApiClient(API_BASE_URL, API_KEY);
}

/**
 * Creates a fresh transfer and prepares it, returning the unsigned
 * transaction and transfer ID.  Each call uses newly generated keypairs
 * so tests are fully isolated.
 */
async function setupTransfer(): Promise<{
  api: ReturnType<typeof createApi>;
  setup: TransferSetup;
}> {
  const api = createApi();
  const sender = createKeypair();

  const transfer: TransferResponse = await api.createTransfer(
    defaultTransferParams({ keypair: sender }),
    generateIdempotencyKey(),
  );

  const prepared: PrepareResponse = await api.prepareTransfer(
    transfer.id,
    generateIdempotencyKey(),
  );

  return {
    api,
    setup: {
      transferId: String(transfer.id),
      unsignedTx: prepared.unsignedSerializedTransaction,
      senderPubkey: sender.publicKey.toBase58(),
    },
  };
}

/**
 * Attempts to submit a signed (or tampered) transaction to confirm-broadcast.
 * Returns a human-readable summary of what happened.
 */
async function tryBroadcast(
  api: ReturnType<typeof createApi>,
  transferId: string | number,
  signedTxBase58: string,
): Promise<{ accepted: boolean; detail: string }> {
  try {
    const result = await api.confirmBroadcast(
      transferId,
      { signedTransaction: signedTxBase58, txType: 'keeperFunding' },
      generateIdempotencyKey(),
    );
    return { accepted: true, detail: `status=${result.status}` };
  } catch (error: unknown) {
    const apiErr = error as ApiError;
    return {
      accepted: false,
      detail: `errorCode=${apiErr.errorCode} message="${apiErr.message}"`,
    };
  }
}

/**
 * Corrupts a single byte inside the signature region of a serialized
 * VersionedTransaction.  The compact-u16 signature-count prefix is 1 byte
 * (value 0x01), followed by 64 bytes of signature data.
 */
function corruptSignatureByte(base58Tx: string): string {
  const bytes = bs58.decode(base58Tx);
  // Byte 0 = signature count (0x01), bytes 1..64 = signature
  // Flip a bit in the middle of the signature (byte 32)
  const sigIndex = 32;
  bytes[sigIndex] = bytes[sigIndex]! ^ 0xff;
  return bs58.encode(bytes);
}

/**
 * Corrupts a byte in the message portion of a serialized
 * VersionedTransaction (i.e. after the signature block).
 * Layout: [1-byte count][64-byte signature][message bytes...]
 * So the message starts at offset 65.
 */
function corruptMessageByte(base58Tx: string): string {
  const bytes = bs58.decode(base58Tx);
  // Modify a byte well inside the message region
  const msgIndex = Math.min(70, bytes.length - 1);
  bytes[msgIndex] = bytes[msgIndex]! ^ 0xff;
  return bs58.encode(bytes);
}

/* ------------------------------------------------------------------ */
/*  Test: signWithWrongKey                                             */
/* ------------------------------------------------------------------ */

async function testSignWithWrongKey(): Promise<TestResult> {
  const name = 'signWithWrongKey';
  const description =
    'Sign the unsigned transaction with a keypair different from fromAddress, then submit to confirm-broadcast';

  const { api, setup } = await setupTransfer();
  const wrongKeypair = createKeypair();

  console.log(`\n[${name}] Signing with unrelated keypair ${wrongKeypair.publicKey.toBase58()}`);
  console.log(`[${name}] Expected signer (fromAddress): ${setup.senderPubkey}`);

  const signedWithWrong = signTransaction(setup.unsignedTx, wrongKeypair);
  const { accepted, detail } = await tryBroadcast(api, setup.transferId, signedWithWrong);

  const verdict = accepted ? 'UNEXPECTED' : 'PASS';
  console.log(`[${name}] ${verdict} — accepted=${accepted} | ${detail}`);

  return { name, description, verdict, detail };
}

/* ------------------------------------------------------------------ */
/*  Test: corruptSignature                                             */
/* ------------------------------------------------------------------ */

async function testCorruptSignature(): Promise<TestResult> {
  const name = 'corruptSignature';
  const description =
    'Sign correctly, then flip a byte inside the 64-byte signature region, submit to confirm-broadcast';

  const sender = createKeypair();
  const api = createApi();

  const transfer = await api.createTransfer(
    defaultTransferParams({ keypair: sender }),
    generateIdempotencyKey(),
  );

  const prepared = await api.prepareTransfer(transfer.id, generateIdempotencyKey());
  const validSigned = signTransaction(prepared.unsignedSerializedTransaction, sender);
  const corrupted = corruptSignatureByte(validSigned);

  // Verify corruption actually changed something
  const originalBytes = bs58.decode(validSigned);
  const corruptedBytes = bs58.decode(corrupted);
  let diffCount = 0;
  for (let i = 0; i < originalBytes.length; i++) {
    if (originalBytes[i] !== corruptedBytes[i]) diffCount++;
  }

  console.log(`\n[${name}] Corrupted ${diffCount} byte(s) in signature region`);

  const { accepted, detail } = await tryBroadcast(api, transfer.id, corrupted);
  const verdict = accepted ? 'UNEXPECTED' : 'PASS';
  console.log(`[${name}] ${verdict} — accepted=${accepted} | ${detail}`);

  return { name, description, verdict, detail };
}

/* ------------------------------------------------------------------ */
/*  Test: signThenCorrupt                                              */
/* ------------------------------------------------------------------ */

async function testSignThenCorrupt(): Promise<TestResult> {
  const name = 'signThenCorrupt';
  const description =
    'Sign correctly, then modify a byte in the message portion (after signatures), submit — signature no longer matches message';

  const sender = createKeypair();
  const api = createApi();

  const transfer = await api.createTransfer(
    defaultTransferParams({ keypair: sender }),
    generateIdempotencyKey(),
  );

  const prepared = await api.prepareTransfer(transfer.id, generateIdempotencyKey());
  const validSigned = signTransaction(prepared.unsignedSerializedTransaction, sender);
  const tampered = corruptMessageByte(validSigned);

  // Verify the signature region is untouched but message differs
  const originalBytes = bs58.decode(validSigned);
  const tamperedBytes = bs58.decode(tampered);
  const sigRegionIntact =
    originalBytes[0] === tamperedBytes[0] &&
    originalBytes[1] === tamperedBytes[1] &&
    originalBytes[64] === tamperedBytes[64];
  let msgDiffCount = 0;
  for (let i = 65; i < originalBytes.length; i++) {
    if (originalBytes[i] !== tamperedBytes[i]) msgDiffCount++;
  }

  console.log(`\n[${name}] Signature region intact: ${sigRegionIntact}`);
  console.log(`[${name}] Message bytes modified: ${msgDiffCount}`);

  const { accepted, detail } = await tryBroadcast(api, transfer.id, tampered);
  const verdict = accepted ? 'UNEXPECTED' : 'PASS';
  console.log(`[${name}] ${verdict} — accepted=${accepted} | ${detail}`);

  return { name, description, verdict, detail };
}

/* ------------------------------------------------------------------ */
/*  Test: unsignedTransaction                                          */
/* ------------------------------------------------------------------ */

async function testUnsignedTransaction(): Promise<TestResult> {
  const name = 'unsignedTransaction';
  const description =
    'Submit the raw unsigned transaction (no signatures) directly to confirm-broadcast';

  const { api, setup } = await setupTransfer();

  // Verify the unsigned tx has no valid signatures by deserializing
  const rawBytes = bs58.decode(setup.unsignedTx);
  const tx = VersionedTransaction.deserialize(rawBytes);
  const sigCount = tx.signatures.length;
  const allZero = tx.signatures.every((sig) => sig.every((b) => b === 0));

  console.log(`\n[${name}] Unsigned tx has ${sigCount} signature slot(s), all-zero: ${allZero}`);

  const { accepted, detail } = await tryBroadcast(api, setup.transferId, setup.unsignedTx);
  const verdict = accepted ? 'UNEXPECTED' : 'PASS';
  console.log(`[${name}] ${verdict} — accepted=${accepted} | ${detail}`);

  return { name, description, verdict, detail };
}

/* ------------------------------------------------------------------ */
/*  Main                                                               */
/* ------------------------------------------------------------------ */

async function main(): Promise<void> {
  console.log('=== 02-signing.ts — Signature Edge-Case Tests ===');
  console.log(`API: ${API_BASE_URL}`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const results: TestResult[] = [];

  const tests: Array<() => Promise<TestResult>> = [
    testSignWithWrongKey,
    testCorruptSignature,
    testSignThenCorrupt,
    testUnsignedTransaction,
  ];

  for (const testFn of tests) {
    try {
      const result = await testFn();
      results.push(result);
    } catch (error: unknown) {
      const apiErr = error as ApiError;
      const name = testFn.name.replace('test', '');
      console.error(`\n[${name}] CRASH — ${apiErr.errorCode}: ${apiErr.message}`);
      results.push({
        name,
        description: 'Test threw an unexpected exception',
        verdict: 'UNEXPECTED',
        detail: `${apiErr.errorCode}: ${apiErr.message}`,
      });
    }
  }

  /* ---- Summary Table ---- */
  console.log('\n\n=== SUMMARY ===');
  console.log('─'.repeat(80));
  console.log(
    'Test'.padEnd(24) +
      'Verdict'.padEnd(12) +
      'Accepted'.padEnd(10) +
      'Detail',
  );
  console.log('─'.repeat(80));

  for (const r of results) {
    const accepted = r.verdict === 'UNEXPECTED' ? 'yes' : 'no';
    console.log(
      r.name.padEnd(24) +
        r.verdict.padEnd(12) +
        accepted.padEnd(10) +
        r.detail.slice(0, 40),
    );
  }

  console.log('─'.repeat(80));

  const passed = results.filter((r) => r.verdict === 'PASS').length;
  const unexpected = results.filter((r) => r.verdict === 'UNEXPECTED').length;
  console.log(`\nTotal: ${results.length} | PASS: ${passed} | UNEXPECTED: ${unexpected}`);

  if (unexpected > 0) {
    console.log('\nUNEXPECTED results may indicate API bugs or missing validation.');
  }
}

main().catch((error: unknown) => {
  const err = error as ApiError;
  console.error(`Fatal: ${err.errorCode}: ${err.message}`);
  process.exit(1);
});
