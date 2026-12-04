-- Queues the mail job $job (a draft as `jobDraftRow` writes one) for the worker, on its own: a mail
-- whose change committed before it was queued. A mail about an account (its payload names one) is
-- queued only while that account exists: one whose account was removed between its read and its
-- insert is dropped, so a teardown that ran meanwhile is not followed by a job about the account.
IF $job.payload.identity = NONE
OR record::exists(type::record('identity', $job.payload.identity)) {
  fn::job_enqueue($job);
};
