import { describe, expect, it } from 'vitest'

import { encodedSize, PartAssembly, splitParts } from './fragments'
import { ROW_FRAME_BYTES } from './limits'
import { encodeRowMessage, type RowPart, rowServerMessage } from './messages'

const generation = { at: '2026-12-09T10:00:00Z', id: 'mbr_ann_acme' }
const current = { generation, sub: 'sub-1' }
const envelope = { region: 'tenant:acme', ...current }

/** A `rows` message whose one document is four times the frame budget. */
function bigMessage(): string {
  const document = Uint8Array.from({ length: 4 * ROW_FRAME_BYTES }, (_, at) => (at * 7) % 256)

  return encodeRowMessage(rowServerMessage, {
    type: 'rows',
    ...envelope,
    unit: 'unit-1',
    last: true,
    complete: false,
    upserts: [
      {
        table: 'memo',
        id: 'mmo_a',
        version: 2,
        form: 'writer',
        values: { body: 'hello' },
        documents: { body: document },
      },
    ],
    removals: [],
  })
}

const bytesOf = (text: string) => new TextEncoder().encode(text)

/** The parts of `text`, as `splitParts` cuts its bytes for `unit`. */
const partsOf = (text: string, unit = 'unit-1') => splitParts(bytesOf(text), { ...envelope, unit })

describe('splitParts', () => {
  it('cuts a message four times the frame budget into parts that each fit in a frame', () => {
    const parts = partsOf(bigMessage())

    expect(parts.length).toBeGreaterThan(4)

    for (const part of parts) {
      expect(encodedSize(encodeRowMessage(rowServerMessage, part))).toBeLessThanOrEqual(
        ROW_FRAME_BYTES,
      )
      expect(part).toMatchObject({ type: 'row-part', unit: 'unit-1', count: parts.length })
    }
  })
})

describe('PartAssembly', () => {
  it('gives back the message byte for byte once its last part arrived, in any order', () => {
    const text = bigMessage()
    const parts = partsOf(text)
    const assembly = new PartAssembly()
    const shuffled = [...parts.slice(1).reverse(), parts[0] ?? expect.unreachable('a part')]
    const taken = shuffled.map((part) => assembly.take(part, current))

    expect(taken.slice(0, -1).every((whole) => whole === undefined)).toBe(true)
    expect(new TextDecoder().decode(taken.at(-1))).toBe(text)
  })

  it('drops a part of another generation or another subscription', () => {
    const assembly = new PartAssembly()
    const [single] = splitParts(bytesOf('{}'), { ...envelope, unit: 'unit-1' })
    const part = single ?? expect.unreachable('one part')

    expect(assembly.take({ ...part, sub: 'sub-0' }, current)).toBeUndefined()
    expect(
      assembly.take({ ...part, generation: { ...generation, id: 'mbr_old' } }, current),
    ).toBeUndefined()
    expect(assembly.take(part, current)).toEqual(bytesOf('{}'))
  })

  it('holds one unit at a time per subscription: a part of a new unit drops the unfinished one', () => {
    const text = bigMessage()
    const first = partsOf(text, 'unit-1')
    const second = partsOf(text, 'unit-2')
    const assembly = new PartAssembly()

    // Unit 1 is cut off after its first part; unit 2 follows whole.
    expect(assembly.take(first[0] as RowPart, current)).toBeUndefined()

    const taken = second.map((part) => assembly.take(part, current))

    expect(new TextDecoder().decode(taken.at(-1))).toBe(text)

    // The rest of unit 1 arriving late assembles nothing.
    expect(first.slice(1).map((part) => assembly.take(part, current))).toEqual(
      first.slice(1).map(() => undefined),
    )
  })

  it('drops a unit whose parts disagree on their count, or name an index past it', () => {
    const parts = partsOf(bigMessage())
    const assembly = new PartAssembly()
    const [head, ...rest] = parts

    expect(assembly.take(head as RowPart, current)).toBeUndefined()
    expect(
      assembly.take({ ...(rest[0] as RowPart), count: parts.length + 1 }, current),
    ).toBeUndefined()
    expect(
      rest.map((part) => assembly.take(part, current)).every((whole) => whole === undefined),
    ).toBe(true)
    expect(assembly.take({ ...(head as RowPart), index: parts.length }, current)).toBeUndefined()
  })
})

describe('encodedSize', () => {
  it('counts the bytes of a text as UTF-8 carries it', () => {
    expect(encodedSize('abc')).toBe(3)
    expect(encodedSize('é€')).toBe(5)
  })
})
