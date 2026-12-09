import type { DataError, LocalDb } from '@workspace/data'
import type { TenantRole } from '@workspace/kernel'

import type { Clock } from '../clock'
import type { Membership, MembershipList } from '../protocol'
import type { ReplicaSchema } from '../schema'
import { RegionHub, singleDatabase } from '../server'
import type { EndReason, SyncTransport } from '../sync'

import { DeviceChannel } from './device-channel'
import { StubRows } from './stub-rows'
import {
  type CompactionAnswer,
  type Gateway,
  membershipListOf,
  type StubTransport,
} from './stub-state'

export type { CompactionAnswer, StubTransport }

export interface GatewayStubOptions {
  /** The gateway's database: the hub keeps the regions' logs there. */
  readonly local: LocalDb
  readonly schema: ReplicaSchema
  readonly clock: Clock
  /** How many log rows after the snapshot make an ack ask for a compaction. */
  readonly compactionLogLimit?: number
  /**
   * What every device is welcomed with; each opens its organisation's region, where the device's
   * batches are checked with the abilities of the membership's role. None by default.
   */
  readonly memberships?: readonly Membership[]
  /** The most bytes of one row frame; the row path's own unless a test needs small frames. */
  readonly rowFrameBytes?: number
}

/** The device a channel of the stub names itself with when the test names none. */
export const STUB_DEVICE = 'test-device'

export interface GatewayStub {
  /** A channel of a device of `identity`, which names itself `device` (`test-device` by default). */
  transport(identity: string, device?: string): StubTransport
  readonly hub: RegionHub
  /** Loses the next batch of the others that the hub sends this device. */
  dropNextFanOutTo(transport: SyncTransport): void
  /** From now on every pushed batch is rejected as a table outside the region. */
  rejectEverything(): void
  /** The next pushed batch is never answered; resolves once it arrived. */
  swallowNextPush(): Promise<void>
  /** The next probe is never answered; resolves once it arrived. */
  swallowNextProbe(): Promise<void>
  /** The next pull is answered with the protocol error a device that is not subscribed gets. */
  refuseNextPull(): void
  /**
   * The next sign-out is taken in, as the gateway does while it ends the session (the device
   * leaves its regions, and nothing it sends after is handled), but the channel stays open;
   * resolves once it arrived.
   */
  keepOpenOnSignOut(): Promise<void>
  /**
   * The next sign-out is taken in, but the session cannot be ended: the gateway closes the
   * channel as a failed server (1011), which ends nothing; resolves once it arrived.
   */
  failNextSignOut(): Promise<void>
  /** How many sign-outs the devices sent. */
  signOuts(): number
  /**
   * Ends the channel of every started device for good, as the gateway does when it refuses the
   * token (`unauthorized`) or signs the device out: the device hears why, then the channel falls.
   */
  endWith(reason: EndReason): void
  /**
   * Closes the channels of `identity` with `code`, those of `device` only when it is given, as
   * the gateway closes the sockets of a device signed out from another one: a code that ends a
   * channel (such as 4001) ends it for good with its reason, any other drops the connection and
   * the device connects again.
   */
  closeChannels(identity: string, device: string | undefined, code: number): void
  /**
   * From now on the devices of `identity` are welcomed with `list`, and each of them connected
   * now is told it, as the gateway tells a change of memberships. The regions a device may name
   * stay those of its first connection.
   */
  setMemberships(identity: string, list: MembershipList): void
  /**
   * The identity's role in organisation `key` changes, in the organisation's turn as the gateway
   * does it: its row subscriptions there are fenced and reconciled, and its devices told the list.
   */
  changeRole(identity: string, key: string, role: TenantRole): Promise<void>
  /** The identity leaves organisation `key`, the same way. */
  removeMember(identity: string, key: string): Promise<void>
  /** The next row ack the hub sends is lost on its way. */
  dropNextRowAck(): void
  /** The row hub restarts, and every device's connection with it. */
  restartRowHub(): void
  /** How many row parts crossed, both ways. */
  rowParts(): number
  /** How many rejects the devices were sent. */
  rejections(): number
  /** The outcomes of the compactions the devices proposed, in order. */
  compactions(): readonly CompactionAnswer[]
  /** What the hub reported through `onError`, and hub calls that failed. */
  failures(): readonly DataError[]
  /** Disconnects every device and closes the hub; the database stays open. */
  close(): Promise<void>
}

/**
 * A gateway without a network for tests of the sync engine: a region hub on the given database
 * and, per device, a transport that behaves like the gateway's connection.
 */
export function gatewayStub(options: GatewayStubOptions): GatewayStub {
  const failures: DataError[] = []
  const hub = new RegionHub({
    databases: singleDatabase(options.local),
    schema: options.schema,
    clock: options.clock,
    onError: (error) => failures.push(error),
    ...(options.compactionLogLimit === undefined
      ? {}
      : { compactionLogLimit: options.compactionLogLimit }),
  })
  const lists = new Map<string, MembershipList>()
  const rows = new StubRows({
    local: options.local,
    schema: options.schema,
    clock: options.clock,
    failures,
    ...(options.rowFrameBytes === undefined ? {} : { frameBytes: options.rowFrameBytes }),
    members: (key) =>
      [...lists].flatMap(([identity, list]) =>
        list.memberships
          .filter(({ tenant }) => tenant.key === key)
          .map(({ role, generation }) => ({ identity, role, generation })),
      ),
  })
  const gateway: Gateway = {
    hub,
    rows,
    schema: options.schema,
    clock: options.clock,
    memberships: options.memberships ?? [],
    lists,
    failures,
    compactions: [],
    rejections: 0,
    signOuts: 0,
    rejectAll: false,
    swallowPush: undefined,
    swallowProbe: undefined,
    refusePull: false,
    keepOpen: undefined,
    failSignOut: undefined,
  }
  const channels: DeviceChannel[] = []
  /** The identity's memberships are `list` now: its devices are told. */
  const tell = (identity: string, list: MembershipList) => {
    lists.set(identity, list)

    for (const channel of channels) {
      if (channel.belongsTo(identity, undefined)) {
        channel.tellMemberships(list)
      }
    }
  }
  /** A membership change of `identity` in `key`, made in the organisation's turn, then told. */
  const change = async (
    identity: string,
    key: string,
    next: (memberships: readonly Membership[]) => Membership[],
  ) => {
    const before = membershipListOf(gateway, identity)
    const list = { memberships: next(before.memberships), revision: before.revision + 1 }

    await rows
      .changeMembership(key, identity, () => lists.set(identity, list))
      .match(
        () => {},
        (error) => failures.push(error),
      )
    tell(identity, list)
  }

  return {
    hub,
    transport(identity, device = STUB_DEVICE) {
      const channel = new DeviceChannel(gateway, identity, device)

      channels.push(channel)

      return channel
    },
    dropNextFanOutTo(transport) {
      const channel = channels.find((candidate) => candidate === transport)

      if (!channel) {
        throw new Error('the transport does not belong to this gateway stub')
      }

      channel.dropNextFanOut()
    },
    rejectEverything() {
      gateway.rejectAll = true
    },
    swallowNextPush() {
      return new Promise((resolve) => {
        gateway.swallowPush = resolve
      })
    },
    swallowNextProbe() {
      return new Promise((resolve) => {
        gateway.swallowProbe = resolve
      })
    },
    refuseNextPull() {
      gateway.refusePull = true
    },
    keepOpenOnSignOut() {
      return new Promise((resolve) => {
        gateway.keepOpen = resolve
      })
    },
    failNextSignOut() {
      return new Promise((resolve) => {
        gateway.failSignOut = resolve
      })
    },
    signOuts: () => gateway.signOuts,
    endWith(reason) {
      for (const channel of channels) {
        channel.end(reason)
      }
    },
    closeChannels(identity, device, code) {
      for (const channel of channels) {
        if (channel.belongsTo(identity, device)) {
          channel.closeWith(code)
        }
      }
    },
    setMemberships(identity, list) {
      tell(identity, list)
    },
    changeRole: (identity, key, role) =>
      change(identity, key, (memberships) =>
        memberships.map((each) => (each.tenant.key === key ? { ...each, role } : each)),
      ),
    removeMember: (identity, key) =>
      change(identity, key, (memberships) =>
        memberships.filter(({ tenant }) => tenant.key !== key),
      ),
    dropNextRowAck() {
      rows.dropNextAck()
    },
    restartRowHub() {
      rows.restart()

      for (const channel of channels) {
        channel.closeWith(1012)
      }
    },
    rowParts: () => rows.parts(),
    rejections: () => gateway.rejections,
    compactions: () => [...gateway.compactions],
    failures: () => [...gateway.failures],
    async close() {
      for (const channel of channels) {
        channel.stop()
      }

      await hub.close()
    },
  }
}
