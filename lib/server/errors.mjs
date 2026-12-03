export class ServiceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export function requireThat(condition, status, code, message) {
  if (!condition) throw new ServiceError(status, code, message);
}
export function unavailable() { return new ServiceError(503, 'REGISTRY_UNAVAILABLE', 'Archive registration is temporarily unavailable. Your saved archive is still usable.'); }
