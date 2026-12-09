import type { ChangeSpec } from '@workspace/kernel'

/** A replica operation is a kernel change spec; commands compile into lists of them. */
export type ReplicaOp = ChangeSpec

export { type Clock, systemClock } from './clock'
export { COMPACTION_LOG_LIMIT } from './compaction-limit'
export { recordKey, splitRecordKey } from './keys'
export { toColumns } from './projection-values'
export { Projector, type ProjectorOptions } from './projector'
export {
  type ImportOutcome,
  type OpenRegionOptions,
  type OutboxRow,
  RegionDoc,
  type RegionRef,
} from './region-doc'
export { identityRegions, privateRegionId, regionRefOf, tenantKeyOf } from './region-ref'
export { type RegionReplacement, replaceRegionDoc } from './region-replacement'
export {
  fieldOf,
  isRowTable,
  type ReplicaField,
  type ReplicaSchema,
  type ReplicaTable,
  type RowColumns,
  rowTablesOf,
  type ServerOwned,
  serverOwnedOf,
  tablesOf,
} from './schema'
export { LoroWritePath, type LoroWritePathOptions } from './write-path'
