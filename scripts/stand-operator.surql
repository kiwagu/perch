-- What an operator sets up once on a stand: the platform namespace, the directory
-- database, the gateway's account and the worker's. The gateway owns the namespace and
-- needs no root account; root stays with the operators. The worker's account is a user of
-- the directory database alone, with the role that reads and writes its data. SurrealDB
-- takes a user's password only as a literal, so these are the local in-memory stands' own;
-- a real deployment defines each user by hand with a password of its own.
DEFINE NAMESPACE IF NOT EXISTS app;
USE NS app;
DEFINE DATABASE IF NOT EXISTS directory;
DEFINE USER OVERWRITE gateway ON NAMESPACE PASSWORD 'gateway-stand-password' ROLES OWNER;
USE NS app DB directory;
DEFINE USER OVERWRITE worker ON DATABASE PASSWORD 'worker-stand-password' ROLES EDITOR;
