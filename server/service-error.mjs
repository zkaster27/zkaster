export class SettlementError extends Error {
  constructor(status, message, retryAfterMs) {
    super(message)
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}
