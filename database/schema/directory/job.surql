-- Background jobs: work a process commits to doing later, kept as rows so that it outlives the
-- process that wrote it and the one that runs it. A job is written in the transaction of the
-- change that calls for it, and the worker process runs it: it claims a due job with a lease, runs
-- its handler and ends it under the lease's generation, so only the attempt holding the job can end
-- it and a job runs at least once, never twice at the same time. A failed attempt retries after a
-- growing pause, and the job gives up after its last one; done and given-up jobs are purged 14 days
-- after they finished. A recurring kind keeps one row, which each ending sets waiting for its next
-- slot. Server-only: the gateway and the worker read and write it as system users, and no record
-- user reads it.

-- @replicate none
-- @id job
DEFINE TABLE OVERWRITE job SCHEMAFULL
  PERMISSIONS
    FOR select, create, update, delete NONE;

-- What the job does: the name of the kind whose handler runs it, such as `jobs.purge`. A worker
-- claims only the kinds it has handlers for, so a kind no running worker knows waits.
DEFINE FIELD OVERWRITE kind ON job TYPE string;
-- The kind's input, checked by the kind's schema when the job is drafted and again when it runs.
-- Fields that carry a token are removed when the job finishes.
DEFINE FIELD OVERWRITE payload ON job TYPE object FLEXIBLE;
-- The key a job made by another job, or a recurring job, is known by: its record key is derived
-- from it, so a second insert of the same key adds nothing. NONE for a job its source wrote.
DEFINE FIELD OVERWRITE key ON job TYPE option<string>;
-- `waiting` until a worker claims it, `running` while an attempt holds its lease, then `done` or
-- `gave-up`; a retry, an expired lease and a recurring job's next slot set it `waiting` again.
DEFINE FIELD OVERWRITE status ON job TYPE string
  ASSERT $value IN ['waiting', 'running', 'done', 'gave-up'];
-- When the job is due: a waiting job runs once this moment has passed.
DEFINE FIELD OVERWRITE run_at ON job TYPE datetime;
-- The attempts that ended in a failure, recorded by the worker; the sixth gives the job up.
DEFINE FIELD OVERWRITE failures ON job TYPE int DEFAULT 0;
-- The attempts whose lease expired with nothing recorded (the worker died or stalled); they use no
-- retry, and the tenth gives the job up.
DEFINE FIELD OVERWRITE expiries ON job TYPE int DEFAULT 0;
-- A random value a claim sets: an ending writes only while the job still holds the generation its
-- attempt claimed it with, so a late ending of an attempt given up changes nothing. NONE while the
-- job is not running.
DEFINE FIELD OVERWRITE generation ON job TYPE option<string>;
-- Until when the running attempt holds the job; once it passed, the job is taken back. NONE while
-- the job is not running.
DEFINE FIELD OVERWRITE lease_until ON job TYPE option<datetime>;
-- The code of the last failure, such as `jobs:ATTEMPT_TIMEOUT`: a code only, never a message.
DEFINE FIELD OVERWRITE last_error ON job TYPE option<string>;
DEFINE FIELD OVERWRITE created_at ON job TYPE datetime
  DEFAULT time::now()
  READONLY;
-- When the job was done or gave up; the purge reads it. NONE while it may still run.
DEFINE FIELD OVERWRITE finished_at ON job TYPE option<datetime>;

-- A worker's claim reads the due waiting jobs through it, in the order they fell due.
DEFINE INDEX OVERWRITE job_status_run_at ON job FIELDS status, run_at;
-- The running jobs whose lease passed, which a worker takes back.
DEFINE INDEX OVERWRITE job_status_lease_until ON job FIELDS status, lease_until;
-- The finished jobs past their retention, which the purge deletes.
DEFINE INDEX OVERWRITE job_status_finished_at ON job FIELDS status, finished_at;
-- The account a job is about, which the account's teardown deletes its jobs by: the payload's
-- `identity` (an identity's key), kept beside it on every write so it can be indexed. NONE for a
-- job about no account.
DEFINE FIELD OVERWRITE identity ON job TYPE option<string>
  VALUE $this.payload.identity;
DEFINE INDEX OVERWRITE job_identity ON job FIELDS identity;

-- Inserts the job $job, a draft as its source made it (`id`, `kind`, `payload`, `key` when it has
-- one, `run_at`), as a waiting job; NONE inserts nothing. A source calls it inside the transaction
-- of the change that calls for the job, in the branch that makes the change, so the job commits
-- with the change or not at all, and a statement that runs again once the change was made adds
-- nothing. It is one nested statement: the transaction's own results keep their places.
DEFINE FUNCTION OVERWRITE fn::job_enqueue($job: option<object>) {
  IF $job != NONE {
    INSERT INTO job {
      id: type::record('job', $job.id),
      kind: $job.kind,
      payload: $job.payload,
      key: $job.key,
      status: 'waiting',
      run_at: $job.run_at,
    }
    RETURN NONE;
  };
};
