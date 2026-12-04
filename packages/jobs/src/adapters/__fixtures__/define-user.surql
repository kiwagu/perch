-- A user definition, which a user of one database with the worker's role may not make.
DEFINE USER OVERWRITE intruder ON DATABASE PASSWORD 'intruder-password' ROLES OWNER;
