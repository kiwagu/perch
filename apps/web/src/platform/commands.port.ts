import type { ResultAsync } from 'neverthrow'

import type { BusError } from '@workspace/cqrs'
import type { Command } from '@workspace/data'
import { token } from '@workspace/di'

/** How a command is run beyond its params. */
export interface ExecuteOptions {
  /**
   * The seed a create's id was minted from (`boundIds`), on a table delivered by rows: the
   * gateway checks through it that the id is bound to its creator.
   */
  readonly seed?: string
}

/** Runs declared commands as the signed-in user: validated, logged, written to the replica. */
export interface CommandsPort {
  execute<Params>(
    command: Command<Params>,
    params: Params,
    options?: ExecuteOptions,
  ): ResultAsync<void, BusError>
}

export const COMMANDS = token<CommandsPort>('Commands')
