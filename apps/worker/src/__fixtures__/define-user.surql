-- A user definition, which the worker's database user may not make.
DEFINE USER OVERWRITE intruder ON DATABASE PASSWORD 'intruder-password' ROLES OWNER;
