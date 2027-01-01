export type ProtocolErrorCode =
  | "encoding"
  | "crypto"
  | "auth"
  | "replay"
  | "expired"
  | "invalid"
  | "too_large";

/** Single error type for every protocol failure. Messages never include key material. */
export class ProtocolError extends Error {
  readonly code: ProtocolErrorCode;
  constructor(code: ProtocolErrorCode, message: string) {
    super(message);
    this.name = "ProtocolError";
    this.code = code;
  }
}
