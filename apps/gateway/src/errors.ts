/** A typed gateway failure: the code says what kind, the message says what happened (REVISION-29DIC WEB-19). */
export type GatewayErrorCode = "ConfigError" | "StartupTimeout";

export class GatewayError extends Error {
  readonly code: GatewayErrorCode;

  constructor(code: GatewayErrorCode, message: string) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
  }
}
