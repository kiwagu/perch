-- Queues $job on its own, as the gateway queues a mail whose change committed elsewhere.
fn::job_enqueue($job);
