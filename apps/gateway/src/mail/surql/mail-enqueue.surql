-- Queues the mail job $job (a draft as `jobDraftRow` writes one) for the worker, on its own: a mail
-- whose change committed before it was queued.
fn::job_enqueue($job);
