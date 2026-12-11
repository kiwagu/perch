/**
 * Test doubles for code that uses the replica: a clock that moves only when a test says so,
 * a gateway without a network for the sync engine, the browser's Web Locks and
 * BroadcastChannel as the leader and the hints between tabs use them, a device database
 * whose region resets a test can fail or hold, and the fixture table `memo`, delivered by rows,
 * for the specs of the code that carries rows.
 */

export { default as memoTable } from '../__fixtures__/memo.surql'
export { memoCommands, memoSchema } from '../__fixtures__/row-memo'

export { FakeHintChannel } from './fake-hint-channel'
export { FakeLocks } from './fake-locks'
export {
  type CompactionAnswer,
  type GatewayStub,
  type GatewayStubOptions,
  gatewayStub,
  STUB_DEVICE,
  type StubTransport,
} from './gateway-stub'
export { interceptRegionResets } from './intercept-region-resets'
export { type ManualClock, manualClock } from './manual-clock'
