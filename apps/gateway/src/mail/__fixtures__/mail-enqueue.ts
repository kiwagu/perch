import type { LocalDb } from '@workspace/data'

import type { MailJobRow } from '../mail-queue'
import enqueueStatement from '../surql/mail-enqueue.surql'

/** Whether a query of the directory is a mail being queued on its own, for a spec to hold or fail it. */
export const isMailEnqueue = (text: string): boolean => text === enqueueStatement

/** Queues `job` on its own, as a change's transaction would with it: none queues nothing. */
export async function enqueued(directory: LocalDb, job: MailJobRow | undefined): Promise<void> {
  await directory.db.query(enqueueStatement, { job })
}
