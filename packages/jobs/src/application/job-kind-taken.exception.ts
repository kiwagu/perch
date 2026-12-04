import { ExceptionBase } from '@workspace/kernel'

/** A second handler for a kind: one kind has one handler in a worker. */
export class JobKindTakenException extends ExceptionBase {
  readonly code = 'jobs:KIND_TAKEN'

  constructor(kind: string) {
    super(`a handler of ${kind} is registered already`)
  }
}
