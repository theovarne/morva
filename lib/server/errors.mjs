export class ServiceError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export function requireThat(condition, status, code, message) {
  if (!condition) throw new ServiceError(status, code, message);
}
const REGISTRY_FAILURE_REASONS = new Set([
  'REGISTRY_CONFIG_MISSING', 'REGISTRY_CONFIG_INCOMPLETE', 'REGISTRY_CONFIG_INVALID',
  'REGISTRY_UNREACHABLE', 'REGISTRY_AUTH_FAILED', 'REGISTRY_RATE_LIMITED',
  'REGISTRY_COMMAND_FAILED', 'REGISTRY_INITIALIZATION_FAILED'
]);
// Return a fixed, non-secret diagnostic code. Never serialize provider errors,
// URLs, credentials or arbitrary exception strings into health or runtime logs.
export function registryReason(value, fallback = 'REGISTRY_UNREACHABLE') {
  const candidate = typeof value === 'string' ? value : value?.reasonCode;
  return REGISTRY_FAILURE_REASONS.has(candidate) ? candidate : fallback;
}
export function unavailable(reasonCode = 'REGISTRY_UNREACHABLE') {
  const error = new ServiceError(503, 'REGISTRY_UNAVAILABLE', 'Archive registration is temporarily unavailable. Your saved archive is still usable.');
  error.reasonCode = registryReason(reasonCode);
  return error;
}
