import { LoroDoc } from 'loro-crdt'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { LocalDb } from '@workspace/data'
import { interceptQueries, openTestDb } from '@workspace/data/testing'

import {
  acceptEdits,
  boundIdentity,
  countRows,
  createIdentity,
  deleteIdentity,
  deletionOf,
  forgedHistory,
  nameIn,
  ownerWriter,
  planFor,
  region,
  shallowSnapshotAt,
  snapshotAt,
  snapshotsOf,
  storedProfile,
} from './__fixtures__/log'
import { RegionLog } from './region-log'
import { SERVER_PEER } from './server-peer'
import compactStatement from './surql/server-compact.surql'

let local: LocalDb

beforeEach(async () => {
  local = (await openTestDb())._unsafeUnwrap()
})

afterEach(async () => {
  await local.close()
})

describe('server region log', () => {
  it('numbers accepted batches without gaps, also under concurrent accepts from two processes', async () => {
    const one = (await RegionLog.load(local, region))._unsafeUnwrap().log
    const two = (await RegionLog.load(local, region))._unsafeUnwrap().log

    const seqs = await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        (n % 2 ? one : two).accept(planFor(`Ann ${n}`), ownerWriter),
      ),
    )

    expect(seqs.map((seq) => seq._unsafeUnwrap()).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, n) => n + 1),
    )
  })

  it('accepts nothing when the projection breaks a schema rule', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    const outcome = await log.accept(planFor(''), ownerWriter) // profile.name ASSERT string::len($value) > 0

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(log.head()).toBe(0)
    expect(await countRows(local, '_replica_update')).toBe(0)
    expect(await countRows(local, 'profile')).toBe(0)
  })

  it('accepts nothing when the projection takes a unique value of another record', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), ownerWriter))._unsafeUnwrap()).toBe(1)

    const outcome = await log.accept(planFor('Ann', 'prf_2'), ownerWriter) // one profile per identity

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(log.head()).toBe(1)
    expect(await countRows(local, '_replica_update')).toBe(1)
    expect(await countRows(local, 'profile')).toBe(1)
  })

  it('deletes before it upserts, so a batch can move a unique value to a new record', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), ownerWriter))._unsafeUnwrap()).toBe(1)

    const moved = planFor('Ann', 'prf_2') // the same identity under a new key
    const deletes = [{ table: 'profile', key: 'prf_1', entry: 'profile/prf_1' }]
    const outcome = await log.accept({ ...moved, deletes }, ownerWriter)

    expect(outcome._unsafeUnwrap()).toBe(2)
    expect(await countRows(local, 'profile')).toBe(1)
    expect(await countRows(local, '_replica_projected')).toBe(1)
  })

  it('accepts nothing when a projected value has the wrong type', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()
    const plan = planFor('Ann')
    const upserts = plan.upserts.map((row) => ({ ...row, data: { ...row.data, email: 42 } }))

    const outcome = await log.accept({ ...plan, upserts }, ownerWriter)

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(log.head()).toBe(0)
    expect(await countRows(local, '_replica_update')).toBe(0)
  })

  it('accepts nothing when the projection changes a read-only field', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), ownerWriter))._unsafeUnwrap()).toBe(1)

    const plan = planFor('Ana')
    const upserts = plan.upserts.map((row) => ({
      ...row,
      data: { ...row.data, created_at: new Date(0) },
    }))
    const outcome = await log.accept({ ...plan, upserts }, ownerWriter)

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(log.head()).toBe(1)
    expect(await countRows(local, '_replica_update')).toBe(1)
  })

  it('accepts nothing when the projection writes a field the table does not define', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()
    const plan = planFor('Ann')
    const upserts = plan.upserts.map((row) => ({
      ...row,
      data: { ...row.data, nickname: 'Annie' },
    }))

    const outcome = await log.accept({ ...plan, upserts }, ownerWriter)

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(log.head()).toBe(0)
    expect(await countRows(local, '_replica_update')).toBe(0)
  })

  it('rolls back the records a refused batch wrote before the one that broke a rule', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()
    const plan = planFor('Ann')
    const upserts = [...plan.upserts, ...planFor('', 'prf_2').upserts]

    const outcome = await log.accept({ ...plan, upserts }, ownerWriter)

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(await countRows(local, 'profile')).toBe(0)
    expect(await countRows(local, '_replica_projected')).toBe(0)
    expect(await countRows(local, '_replica_update')).toBe(0)
    expect(await countRows(local, '_replica_head')).toBe(0)
  })

  it('loads a region from its snapshot and the rows after it', async () => {
    const { log, doc } = (await RegionLog.load(local, region))._unsafeUnwrap()

    await acceptEdits(log, doc, ['Ann', 'Ana', 'Anna'])
    expect((await log.compact(2, snapshotAt(doc, 2), snapshotsOf(doc)))._unsafeUnwrap()).toBe(
      'accepted',
    )
    expect(await countRows(local, '_replica_update')).toBe(1)

    const reloaded = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect(reloaded.log.head()).toBe(3)
    expect(reloaded.log.covers()).toBe(2)
    expect(nameIn(reloaded.doc)).toBe('Anna')
  })

  it('refuses a compaction beyond the head, behind the last one, or of another version', async () => {
    const { log, doc } = (await RegionLog.load(local, region))._unsafeUnwrap()

    await acceptEdits(log, doc, ['Ann', 'Ana'])

    expect((await log.compact(3, snapshotAt(doc, 2), snapshotsOf(doc)))._unsafeUnwrap()).toBe(
      'beyond-head',
    )
    expect((await log.compact(2, snapshotAt(doc, 1), snapshotsOf(doc)))._unsafeUnwrap()).toBe(
      'version-mismatch',
    )
    expect((await log.compact(2, snapshotAt(doc, 2), snapshotsOf(doc)))._unsafeUnwrap()).toBe(
      'accepted',
    )
    expect((await log.compact(1, snapshotAt(doc, 1), snapshotsOf(doc)))._unsafeUnwrap()).toBe(
      'stale',
    )
  })

  it('stores the snapshot it is handed for the row, never the proposed bytes, which only have to match its version', async () => {
    const { log, doc } = (await RegionLog.load(local, region))._unsafeUnwrap()

    await acceptEdits(log, doc, ['Ann', 'Ana'])

    // Another device's history under the author's peer id and counters: the same version, other names.
    const forged = forgedHistory(doc, ['Mallory', 'Eve'])
    const asked: number[] = []

    expect(forged.version().compare(doc.version())).toBe(0)

    const outcome = await log.compact(2, forged.export({ mode: 'snapshot' }), (version) => {
      asked.push(version.compare(doc.version()) ?? Number.NaN)

      return snapshotAt(doc, 2)
    })

    expect(outcome._unsafeUnwrap()).toBe('accepted')
    // The log asks for the snapshot of the version its row stores.
    expect(asked).toEqual([0])

    const reloaded = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect(nameIn(reloaded.doc)).toBe('Ana')
    expect(reloaded.log.covers()).toBe(2)
  })

  it('asks for no snapshot when the proposal is refused', async () => {
    const { log, doc } = (await RegionLog.load(local, region))._unsafeUnwrap()
    let asked = 0
    const snapshotOf = () => {
      asked += 1

      return snapshotAt(doc, 2)
    }

    await acceptEdits(log, doc, ['Ann', 'Ana'])

    expect((await log.compact(2, snapshotAt(doc, 1), snapshotOf))._unsafeUnwrap()).toBe(
      'version-mismatch',
    )
    expect(
      (await log.compact(2, shallowSnapshotAt(doc, 2), snapshotOf))._unsafeUnwrapErr().code,
    ).toBe('data:WRITE_REJECTED')
    expect(asked).toBe(0)
    expect(await countRows(local, '_replica_snapshot')).toBe(0)
  })

  it('refuses a shallow snapshot, which lacks the history older updates depend on', async () => {
    const { log, doc } = (await RegionLog.load(local, region))._unsafeUnwrap()

    await acceptEdits(log, doc, ['Ann', 'Ana'])

    const outcome = await log.compact(2, shallowSnapshotAt(doc, 2), snapshotsOf(doc))

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(log.covers()).toBe(0)
    expect(await countRows(local, '_replica_update')).toBe(2)
    expect(await countRows(local, '_replica_snapshot')).toBe(0)
  })

  it('reports a compaction that another process carried out first as stale', async () => {
    const { log, doc } = (await RegionLog.load(local, region))._unsafeUnwrap()

    await acceptEdits(log, doc, ['Ann', 'Ana'])
    let reached = () => {}
    let release = () => {}
    const atCompaction = new Promise<void>((resolve) => {
      reached = resolve
    })
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const slow = interceptQueries(local, (text) => {
      if (text === compactStatement) {
        reached()

        return gate
      }
    })
    const late = (await RegionLog.load(slow, region))._unsafeUnwrap().log

    const outcome = late.compact(2, snapshotAt(doc, 2), snapshotsOf(doc))

    await atCompaction
    expect((await log.compact(2, snapshotAt(doc, 2), snapshotsOf(doc)))._unsafeUnwrap()).toBe(
      'accepted',
    )
    release()

    expect((await outcome)._unsafeUnwrap()).toBe('stale')
  })
})

describe('record ownership across regions on one database', () => {
  const other = 'identity:idn_b'

  it('refuses a batch of another region that writes a record this region owns, keeping the record', async () => {
    const mine = (await RegionLog.load(local, region))._unsafeUnwrap().log
    const theirs = (await RegionLog.load(local, other))._unsafeUnwrap().log

    expect((await mine.accept(planFor('Ann'), ownerWriter))._unsafeUnwrap()).toBe(1)

    // The other region's own profile goes first, so no unique value stands in the way.
    const outcome = await theirs.accept(planFor('Taken', 'prf_1', other), ownerWriter)

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(outcome._unsafeUnwrapErr().message).toMatch(/^ownership: profile\/prf_1 /)
    expect(theirs.head()).toBe(0)
    expect(await storedProfile(local, 'prf_1')).toEqual({ name: 'Ann', identity: region })
    expect(await countRows(local, '_replica_update')).toBe(1)
  })

  it('refuses a batch of another region that deletes a record this region owns', async () => {
    const mine = (await RegionLog.load(local, region))._unsafeUnwrap().log
    const theirs = (await RegionLog.load(local, other))._unsafeUnwrap().log

    expect((await mine.accept(planFor('Ann'), ownerWriter))._unsafeUnwrap()).toBe(1)

    const outcome = await theirs.accept(deletionOf('prf_1', other), ownerWriter)

    expect(outcome._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(outcome._unsafeUnwrapErr().message).toMatch(/^ownership: profile\/prf_1 /)
    expect(await storedProfile(local, 'prf_1')).toEqual({ name: 'Ann', identity: region })
    expect(await countRows(local, '_replica_projected')).toBe(1)
  })

  it('labels a unique-index refusal on a record key that looks like an ownership refusal as the index one', async () => {
    const mine = (await RegionLog.load(local, region))._unsafeUnwrap().log

    expect((await mine.accept(planFor('Ann', 'ownership:x'), ownerWriter))._unsafeUnwrap()).toBe(1)

    // One profile per identity: the second breaks the index, whose message ends with the record `ownership:x`.
    const outcome = await mine.accept(planFor('Ann'), ownerWriter)
    const error = outcome._unsafeUnwrapErr()

    expect(error.code).toBe('data:WRITE_REJECTED')
    expect(error.message).not.toMatch(/^ownership/)
    expect(error.message).toBe(`a batch of ${region} breaks a schema rule`)
    expect(String(error.cause)).toMatch(/profile_identity.*ownership:x/)
  })

  it('accepts a record under a key nobody holds yet, next to the records of another region', async () => {
    const mine = (await RegionLog.load(local, region))._unsafeUnwrap().log
    const theirs = (await RegionLog.load(local, other))._unsafeUnwrap().log

    expect((await mine.accept(planFor('Ann'), ownerWriter))._unsafeUnwrap()).toBe(1)
    expect((await theirs.accept(planFor('Bea', 'prf_2', other), ownerWriter))._unsafeUnwrap()).toBe(
      1,
    )
    expect((await theirs.accept(planFor('Bee', 'prf_2', other), ownerWriter))._unsafeUnwrap()).toBe(
      2,
    )

    expect(await storedProfile(local, 'prf_1')).toEqual({ name: 'Ann', identity: region })
    expect(await storedProfile(local, 'prf_2')).toEqual({ name: 'Bee', identity: other })
  })
})

describe('peer bindings', () => {
  const ann = { identity: 'idn_a', peers: ['42'] }

  it('binds each peer of an accepted batch to the identity that pushed it', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), ann))._unsafeUnwrap()).toBe(1)
    expect(await boundIdentity(local, region, '42')).toBe('idn_a')
  })

  it('accepts later batches of the same identity under its peer', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), ann))._unsafeUnwrap()).toBe(1)
    expect((await log.accept(planFor('Ana'), ann))._unsafeUnwrap()).toBe(2)
  })

  it('refuses a batch of another identity under a bound peer whole: no log row, no projection, none of its peers bound', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), ann))._unsafeUnwrap()).toBe(1)

    const refused = await log.accept(planFor('Bob'), { identity: 'idn_b', peers: ['42', '7'] })

    expect(refused._unsafeUnwrapErr()).toMatchObject({
      code: 'data:WRITE_REJECTED',
      message: `peer: 42 writes as another identity in ${region}`,
    })
    expect(log.head()).toBe(1)
    expect(await countRows(local, '_replica_update')).toBe(1)
    expect((await storedProfile(local, 'prf_1'))?.name).toBe('Ann')
    expect(await boundIdentity(local, region, '7')).toBeUndefined()
  })

  it('keeps the bindings in the region database: a log loaded again refuses the same batch', async () => {
    const first = (await RegionLog.load(local, region))._unsafeUnwrap().log

    expect((await first.accept(planFor('Ann'), ann))._unsafeUnwrap()).toBe(1)

    const again = (await RegionLog.load(local, region))._unsafeUnwrap().log
    const refused = await again.accept(planFor('Bob'), { identity: 'idn_b', peers: ['42'] })

    expect(refused._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
    expect(again.head()).toBe(1)
  })

  it('binds a peer per region', async () => {
    const other = 'identity:idn_b'
    const mine = (await RegionLog.load(local, region))._unsafeUnwrap().log
    const theirs = (await RegionLog.load(local, other))._unsafeUnwrap().log

    expect((await mine.accept(planFor('Ann'), ann))._unsafeUnwrap()).toBe(1)
    expect(
      (
        await theirs.accept(planFor('Bob', 'prf_9', other), { identity: 'idn_b', peers: ['42'] })
      )._unsafeUnwrap(),
    ).toBe(1)
    expect(await boundIdentity(local, other, '42')).toBe('idn_b')
  })

  it("refuses a device's batch that brings changes of the server's peer whole, binding none of its peers", async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    const refused = await log.accept(planFor('Ann'), {
      identity: 'idn_a',
      peers: ['42', SERVER_PEER],
    })

    expect(refused._unsafeUnwrapErr()).toMatchObject({
      code: 'data:WRITE_REJECTED',
      message: `peer: ${SERVER_PEER} is the server's own in ${region}`,
    })
    expect(log.head()).toBe(0)
    expect(await countRows(local, '_replica_update')).toBe(0)
    expect(await boundIdentity(local, region, '42')).toBeUndefined()
  })

  it("numbers the server's own change like a batch and binds its peer to no identity", async () => {
    await createIdentity(local, 'idn_a')
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), ann))._unsafeUnwrap()).toBe(1)
    expect((await log.accept(planFor('Ana'), 'server'))._unsafeUnwrap()).toBe(2)
    expect((await storedProfile(local, 'prf_1'))?.name).toBe('Ana')
    expect(await boundIdentity(local, region, SERVER_PEER)).toBeUndefined()
    expect(await countRows(local, '_replica_peer')).toBe(1)
  })

  it("refuses the server's own change into a private region whose identity is gone, logging nothing", async () => {
    await createIdentity(local, 'idn_a')
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()

    expect((await log.accept(planFor('Ann'), 'server'))._unsafeUnwrap()).toBe(1)

    await deleteIdentity(local, 'idn_a')

    const refused = (await log.accept(planFor('Ana'), 'server'))._unsafeUnwrapErr()

    expect(refused.code).toBe('data:WRITE_REJECTED')
    expect(refused.message).toBe(
      'identity: identity:idn_a is gone, so identity:idn_a takes no write of the server',
    )
    expect(await countRows(local, '_replica_update')).toBe(1)
    expect(log.head()).toBe(1)
    expect((await log.accept(planFor('Ana'), ann))._unsafeUnwrap()).toBe(2)
  })

  it('a binding made through one log holds for another log of the same region', async () => {
    const one = (await RegionLog.load(local, region))._unsafeUnwrap().log
    const two = (await RegionLog.load(local, region))._unsafeUnwrap().log

    expect((await one.accept(planFor('Ann'), ann))._unsafeUnwrap()).toBe(1)

    const refused = await two.accept(planFor('Bob'), { identity: 'idn_b', peers: ['42'] })

    expect(refused._unsafeUnwrapErr().code).toBe('data:WRITE_REJECTED')
  })
})

describe('a compaction the server asks for itself', () => {
  it('replaces the rows up to the head with its own snapshot, and resolves to the row it covers', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()
    const doc = new LoroDoc()

    await acceptEdits(log, doc, ['Ann', 'Ana', 'Anna'])

    expect((await log.compactHead(() => doc.export({ mode: 'snapshot' })))._unsafeUnwrap()).toBe(3)
    expect(log.covers()).toBe(3)
    expect(await countRows(local, '_replica_update')).toBe(0)
    expect(nameIn((await RegionLog.load(local, region))._unsafeUnwrap().doc)).toBe('Anna')
  })

  it('changes nothing with no row past the snapshot, never exporting one', async () => {
    const { log } = (await RegionLog.load(local, region))._unsafeUnwrap()
    const doc = new LoroDoc()
    const exported: number[] = []
    const snapshotOf = () => {
      exported.push(log.head())

      return doc.export({ mode: 'snapshot' })
    }

    expect((await log.compactHead(snapshotOf))._unsafeUnwrap()).toBe(0)

    await acceptEdits(log, doc, ['Ann'])

    expect((await log.compactHead(snapshotOf))._unsafeUnwrap()).toBe(1)
    expect((await log.compactHead(snapshotOf))._unsafeUnwrap()).toBe(1)
    expect(exported).toEqual([1])
  })
})
