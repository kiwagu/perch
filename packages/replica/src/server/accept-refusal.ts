import { type DataError, dataError } from '@workspace/data'

import { messageOf } from '../failure'

/**
 * How SurrealDB words a write that breaks a schema rule: a field's type, a field's ASSERT,
 * a UNIQUE index, a READONLY field, or a field a SCHEMAFULL table does not define.
 */
const SCHEMA_VIOLATIONS: readonly RegExp[] = [
  /^Couldn't coerce value for field `/,
  /, but field must conform to: /,
  /^Database index `[^`]+` already contains /,
  /^Found changed value for field `[^`]+`, with record `.+`, but field is readonly$/,
  /^Found field '[^']+', but no such field exists for table /,
]

/**
 * What the accept transaction throws for a record of another region, `ownership:<entry>`, as
 * SurrealDB reports a THROW: `An error occurred: <text>`. Anchored, so a record key that looks
 * like it, inside another error's message, is not taken for a refusal.
 */
const OWNERSHIP_REFUSAL = /^An error occurred: ownership:(.+)$/

/** What the accept transaction throws for a batch under a peer another identity writes as, `peer:<peer>`. */
const PEER_REFUSAL = /^An error occurred: peer:(.+)$/

/** What it throws for a write of the server's own into a private region whose identity is gone. */
const OWNER_REFUSAL = /^An error occurred: owner-gone:(.+)$/

function breaksSchemaRule(cause: unknown): boolean {
  const message = messageOf(cause)

  return SCHEMA_VIOLATIONS.some((pattern) => pattern.test(message))
}

/**
 * The error a failed accept transaction of `region` stands for: a record of another region, a
 * peer another identity writes as, an identity that is gone, a schema rule, or a failure. `what`
 * names the write in the message: a batch of the region unless the caller says otherwise.
 */
export function acceptRefusal(
  region: string,
  cause: unknown,
  what = `a batch of ${region}`,
): DataError {
  const gone = OWNER_REFUSAL.exec(messageOf(cause))?.[1]

  if (gone) {
    return dataError(
      'data:WRITE_REJECTED',
      `identity: ${gone} is gone, so ${region} takes no write of the server`,
      cause,
    )
  }

  const peer = PEER_REFUSAL.exec(messageOf(cause))?.[1]

  if (peer) {
    return dataError(
      'data:WRITE_REJECTED',
      `peer: ${peer} writes as another identity in ${region}`,
      cause,
    )
  }

  const foreign = OWNERSHIP_REFUSAL.exec(messageOf(cause))?.[1]

  if (foreign) {
    return dataError(
      'data:WRITE_REJECTED',
      `ownership: ${foreign} is not a record of ${region}`,
      cause,
    )
  }

  return breaksSchemaRule(cause)
    ? dataError('data:WRITE_REJECTED', `${what} breaks a schema rule`, cause)
    : dataError('data:WRITE_FAILED', `could not accept ${what}`, cause)
}
