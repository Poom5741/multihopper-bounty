import { Keypair, VersionedTransaction } from '@solana/web3.js';
import { v4 as uuidv4 } from 'uuid';
import bs58 from 'bs58';

export type Token = 'SOL' | 'USDC' | 'USDT' | 'PYUSD' | 'EURC';
export type Network = 'devnet' | 'mainnet';

export interface TransferParams {
  fromToken: Token;
  toToken: Token;
  amount: number;
  amountRaw: string;
  amountTokens: string;
  fromAddress: string;
  toAddress: string;
  keeperAddress: string;
  tokenMint: string;
  sourceOwner: string;
  recipientWallet: string;
  hops: number;
  arrivalSeconds?: number;
}

export interface TransferResponse {
  id: number | string;
  externalId: string | null;
  supportBundleId: string;
  tokenMint: string;
  tokenSymbol: string | null;
  amountRaw: string;
  amountTokens: string;
  sourceOwner: string;
  recipientWallet: string;
  fundingStrategy: string;
  hops: number;
  arrivalSeconds: number;
  pricingTier: string;
  percentFeeBps: number;
  percentFeeRaw: string;
  totalFlatFeeLamports: number;
  recipientReceivesRaw: string;
  status: string;
  isTest: boolean;
  quotedAt: string;
  completedAt: string | null;
  expiresAt: string;
  createdAt: string;
  [key: string]: unknown;
}

export interface PrepareResponse {
  unsignedSerializedTransaction: string;
  blockhash: string;
  [key: string]: unknown;
}

export interface ConfirmBroadcastResponse {
  status: string;
  signature?: string;
  [key: string]: unknown;
}

export interface ApiError {
  errorCode: string;
  message: string;
  details?: any;
}

// Known token mint addresses (devnet)
export const TOKEN_MINTS: Record<string, string> = {
  SOL: 'So11111111111111111111111111111111111111112',
  USDC: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
};

export function defaultTransferParams(overrides?: Partial<TransferParams> & { keypair?: Keypair }): TransferParams {
  const kp = overrides?.keypair ?? createKeypair();
  const receiver = createKeypair();
  const addr = kp.publicKey.toBase58();
  const params: TransferParams = {
    fromToken: 'SOL',
    toToken: 'USDC',
    amount: 1000000,
    amountRaw: '1000000000',
    amountTokens: '1.0',
    fromAddress: addr,
    toAddress: receiver.publicKey.toBase58(),
    keeperAddress: addr,
    sourceOwner: addr,
    recipientWallet: receiver.publicKey.toBase58(),
    tokenMint: TOKEN_MINTS.SOL,
    hops: 3,
    ...overrides,
  };
  delete (params as any).keypair;
  return params;
}

export const API_BASE_URL = 'https://devnet.multihopper.com/api/v1';
export const API_KEY = 'mh_test_495efdb9ad9dd0957f31dee3532d610f392614fb481570f1a940a9f4225c2c6b';

export function generateIdempotencyKey(): string {
  return uuidv4();
}

function isApiError(error: unknown): error is ApiError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'errorCode' in error &&
    'message' in error
  );
}

async function parseErrorResponse(response: Response): Promise<ApiError> {
  const raw = await response.json().catch(() => ({})) as Record<string, unknown>;
  // API wraps errors in { error: { code, message, requestId } }
  const err = (raw.error as Record<string, unknown> | undefined) ?? raw;
  return {
    errorCode: String(err.code ?? err.errorCode ?? `HTTP_${response.status}`),
    message: String(err.message ?? `HTTP error ${response.status}`),
    details: err.details ?? err.requestId,
  };
}

function wrapFetchError(error: unknown): never {
  if (isApiError(error)) {
    throw error;
  }
  throw {
    errorCode: 'NETWORK_ERROR',
    message: error instanceof Error ? error.message : 'Network request failed',
  } satisfies ApiError;
}

export function createApiClient(baseUrl: string, apiKey: string) {
  const postHeaders = (idempotencyKey: string) => ({
    'x-api-key': apiKey,
    'Idempotency-Key': idempotencyKey,
    'Content-Type': 'application/json',
  });

  return {
    async createTransfer(
      params: TransferParams,
      idempotencyKey: string
    ): Promise<TransferResponse> {
      try {
        const response = await fetch(`${baseUrl}/transfers`, {
          method: 'POST',
          headers: postHeaders(idempotencyKey),
          body: JSON.stringify(params),
        });
        if (!response.ok) throw await parseErrorResponse(response);
        return await response.json() as TransferResponse;
      } catch (error) {
        wrapFetchError(error);
      }
    },

    async prepareTransfer(
      id: string | number,
      idempotencyKey: string
    ): Promise<PrepareResponse> {
      try {
        const response = await fetch(`${baseUrl}/transfers/${String(id)}/prepare`, {
          method: 'POST',
          headers: {
            'x-api-key': apiKey,
            'Idempotency-Key': idempotencyKey,
          },
        });
        if (!response.ok) throw await parseErrorResponse(response);
        return await response.json() as PrepareResponse;
      } catch (error) {
        wrapFetchError(error);
      }
    },

    async confirmBroadcast(
      id: string | number,
      body: { signedTransaction: string; txType: 'keeperFunding' | 'remaining' },
      idempotencyKey: string
    ): Promise<ConfirmBroadcastResponse> {
      try {
        const response = await fetch(`${baseUrl}/transfers/${String(id)}/confirm-broadcast`, {
          method: 'POST',
          headers: postHeaders(idempotencyKey),
          body: JSON.stringify(body),
        });
        if (!response.ok) throw await parseErrorResponse(response);
        return await response.json() as ConfirmBroadcastResponse;
      } catch (error) {
        wrapFetchError(error);
      }
    },

    async getTransfer(id: string | number): Promise<TransferResponse> {
      try {
        const response = await fetch(`${baseUrl}/transfers/${String(id)}`, {
          method: 'GET',
          headers: {
            'x-api-key': apiKey,
          },
        });
        if (!response.ok) throw await parseErrorResponse(response);
        return await response.json() as TransferResponse;
      } catch (error) {
        wrapFetchError(error);
      }
    },
  };
}

export function signTransaction(base58Tx: string, keypair: Keypair): string {
  try {
    const serializedTx = bs58.decode(base58Tx);
    const transaction = VersionedTransaction.deserialize(serializedTx);
    transaction.sign([keypair]);
    const signedSerialized = transaction.serialize();
    return bs58.encode(signedSerialized);
  } catch (error) {
    throw {
      errorCode: 'SIGN_ERROR',
      message: error instanceof Error ? error.message : 'Transaction signing failed',
    } satisfies ApiError;
  }
}

export function createKeypair(): Keypair {
  return Keypair.generate();
}

export function keypairFromSecretKey(secretKeyBase58: string): Keypair {
  try {
    const secretKey = bs58.decode(secretKeyBase58);
    return Keypair.fromSecretKey(secretKey);
  } catch (error) {
    throw {
      errorCode: 'KEYPAIR_ERROR',
      message: error instanceof Error ? error.message : 'Invalid secret key',
    } satisfies ApiError;
  }
}

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
