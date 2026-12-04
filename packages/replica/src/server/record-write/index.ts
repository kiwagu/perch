/** The server's own changes to one record of a region, planned on a fork of its document as the log accepts them. */

export type { FieldValue, PlanInput } from './checks'
export { planRecordDelete, type RecordDelete } from './delete'
export { planRecordWrite, type RecordWrite } from './set'
export {
  type PlannedUpsert,
  planRecordUpsert,
  type RecordUpsert,
  type UpsertOutcome,
} from './upsert'
