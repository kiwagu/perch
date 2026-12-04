import { ExceptionBase } from '@workspace/kernel'

/** A handler of a kind that does not recur asked to run again: only a recurring row re-arms. */
export class JobAgainNotRecurringException extends ExceptionBase {
  readonly code = 'jobs:AGAIN_NOT_RECURRING'

  constructor(kind: string) {
    super(`${kind} asked to run again, but it is not a recurring kind`)
  }
}
