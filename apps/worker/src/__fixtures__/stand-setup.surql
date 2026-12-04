-- A namespace of the worker's stand specs alone, made afresh: its `directory` database, without the
-- schema, and a user of that database alone with the worker's role. The password is these specs'
-- own, on a local stand.
REMOVE NAMESPACE IF EXISTS worker_spec;
DEFINE NAMESPACE worker_spec;
USE NS worker_spec;
DEFINE DATABASE directory;
USE NS worker_spec DB directory;
DEFINE USER OVERWRITE worker_spec_user ON DATABASE PASSWORD 'worker-spec-password' ROLES EDITOR;
