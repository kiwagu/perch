import enqueueStatement from '../surql/mail-enqueue.surql'

/** Whether a query of the directory is a mail being queued on its own, for a spec to hold or fail it. */
export const isMailEnqueue = (text: string): boolean => text === enqueueStatement
