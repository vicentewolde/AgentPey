/**
 * Typed errors for the whole project. Every failure a caller can act on has a
 * stable `code`; the HTTP status is derived from it so the gateway never
 * invents statuses route by route.
 */
export const ERROR_CODES = [
  "ConfigError",
  "ValidationError",
  "ProductNotFound",
  "OrderNotFound",
  "ReceiptNotFound",
  "OutOfStock",
  "IdempotencyConflict",
  "AdapterError",
  "PaymentError",
  "ReceiptInvalid",
  // Money moved and the gateway cannot turn it into an order. Never a 4xx: the
  // payer did nothing wrong and must not be invited to pay again.
  "SettlementUnaccounted",
  "AnchorError",
  // A store's purchase-escrow refused or failed a write, or holds what a read did not expect (T159).
  "EscrowError",
  "NetworkError",
  // Multi-merchant platform (T103, C-140).
  "ComercioNotFound",
  "ComercioConflict",
  "SecretUnreadable",
  "StorageError",
  // Merchant onboarding on the portal (T105, VT-29). One code per check, so
  // the portal can say exactly what to fix.
  "SessionRequired",
  "WalletProofInvalid",
  "SlugUnavailable",
  "PayoutAccountNotReady",
  "StoreCredentialsRejected",
  "SigningKeyNotFunded",
  "DisputeRefused",
  "EvidenceReadDenied",
  // A digital product's download asked for without a valid link from whoever paid (T188, Y-5, Y-11).
  "DownloadDenied",
  // The digital file could not be fetched from where the store keeps it (T188).
  "DownloadUnavailable",
  // An operator-only route called without the store's operator token (REVISION-29DIC VIT-02).
  "OperatorRequired",
  // Too many requests from one caller in a window (REVISION-29DIC VIT-03, VIT-09, VIT-10).
  "RateLimited",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_HTTP_STATUS: Readonly<Record<ErrorCode, number>> = {
  ConfigError: 500,
  ValidationError: 400,
  ProductNotFound: 404,
  OrderNotFound: 404,
  ReceiptNotFound: 404,
  OutOfStock: 409,
  IdempotencyConflict: 409,
  AdapterError: 502,
  PaymentError: 402,
  ReceiptInvalid: 422,
  SettlementUnaccounted: 500,
  AnchorError: 502,
  EscrowError: 502,
  NetworkError: 503,
  ComercioNotFound: 404,
  ComercioConflict: 409,
  // A sealed secret that will not open is our fault, never the caller's.
  SecretUnreadable: 500,
  StorageError: 503,
  SessionRequired: 401,
  WalletProofInvalid: 401,
  SlugUnavailable: 409,
  PayoutAccountNotReady: 422,
  StoreCredentialsRejected: 422,
  // Friendbot or Horizon failed us; the owner did nothing wrong.
  SigningKeyNotFunded: 502,
  // A dispute document that does not match the escrow, or arrives outside its window (T163).
  DisputeRefused: 409,
  // A dispute file asked for without a valid read link from someone in the dispute (T184).
  EvidenceReadDenied: 401,
  DownloadDenied: 401,
  DownloadUnavailable: 502,
  OperatorRequired: 401,
  RateLimited: 429,
};

export interface VitrineeErrorOptions {
  details?: Record<string, unknown>;
  cause?: unknown;
}

export class VitrineeError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;
  readonly httpStatus: number;

  constructor(code: ErrorCode, message: string, options: VitrineeErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "VitrineeError";
    this.code = code;
    this.details = options.details ?? {};
    this.httpStatus = ERROR_HTTP_STATUS[code];
  }

  /** Wire shape. Never includes `cause`, which may carry secrets or stack traces. */
  toJSON(): { error: ErrorCode; message: string; details: Record<string, unknown> } {
    return { error: this.code, message: this.message, details: this.details };
  }
}

export function isVitrineeError(value: unknown): value is VitrineeError {
  return value instanceof VitrineeError;
}
