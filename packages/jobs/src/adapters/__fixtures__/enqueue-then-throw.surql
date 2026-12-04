-- A change that enqueues $job and then fails: nothing of it may be kept, the job with it.
BEGIN TRANSACTION;
  fn::job_enqueue($job);
  THROW 'the change failed';
COMMIT TRANSACTION;
