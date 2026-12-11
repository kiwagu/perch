const msPerSecond = 1000

/** A wait in whole seconds, rounded up and at least one: what a refusal past a limit says. */
export const retryAfterSeconds = (retryAfterMs: number): number =>
  Math.max(1, Math.ceil(retryAfterMs / msPerSecond))

/** 429 { code: 'rate-limited' } with Retry-After in whole seconds, at least 1. */
export function tooMany(refused: { readonly retryAfterMs: number }): Response {
  return Response.json(
    { code: 'rate-limited' },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds(refused.retryAfterMs)) } },
  )
}
