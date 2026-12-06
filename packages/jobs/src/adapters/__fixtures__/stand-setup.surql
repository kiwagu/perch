-- A namespace of the jobs package's stand specs alone, made afresh: its `directory` database and a
-- user of that database alone with the worker's role, which reads and writes data. The password is
-- these specs' own, on a local stand.
REMOVE NAMESPACE IF EXISTS jobs_spec;
DEFINE NAMESPACE jobs_spec;
USE NS jobs_spec;
DEFINE DATABASE directory;
USE NS jobs_spec DB directory;
DEFINE USER OVERWRITE jobs_worker ON DATABASE PASSWORD 'jobs-spec-password' ROLES EDITOR;
