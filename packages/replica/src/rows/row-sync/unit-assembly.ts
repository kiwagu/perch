import { PartAssembly } from '../fragments'
import {
  decodeRowMessage,
  type RowServerMessage,
  type RowsFrame,
  rowServerMessage,
} from '../messages'

type RowPartMessage = Extract<RowServerMessage, { type: 'row-part' }>

/**
 * What a device puts together from its subscription's frames: a message from its parts, and a
 * unit from its frames, handed over only once the unit's last frame arrived. A part or a frame of
 * a new unit drops an unfinished one, as the gateway never interleaves two units.
 */
export class UnitAssembly {
  #parts = new PartAssembly()
  #unit: { readonly id: string; readonly frames: RowsFrame[] } | undefined

  /** Forgets what was being put together: the subscription changed or the channel went down. */
  reset(): void {
    this.#parts = new PartAssembly()
    this.#unit = undefined
  }

  /** Takes a part: the whole message once its last part came, `broken` when it does not read. */
  part(part: RowPartMessage): RowServerMessage | 'broken' | undefined {
    const whole = this.#parts.take(part, { generation: part.generation, sub: part.sub })

    if (whole === undefined) {
      return undefined
    }

    const decoded = decodeRowMessage(rowServerMessage, new TextDecoder().decode(whole))

    return decoded.isErr() || decoded.value.type === 'row-part' ? 'broken' : decoded.value
  }

  /** Takes a frame: the whole unit's frames once its last frame came. */
  frame(frame: RowsFrame): readonly RowsFrame[] | undefined {
    const unit = this.#unit?.id === frame.unit ? this.#unit : { id: frame.unit, frames: [] }

    unit.frames.push(frame)
    this.#unit = frame.last ? undefined : unit

    return frame.last ? unit.frames : undefined
  }
}
