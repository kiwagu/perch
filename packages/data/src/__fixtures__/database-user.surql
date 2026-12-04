-- A user of the selected database alone that reads and writes its data, as a server stand's
-- worker connects.
DEFINE USER OVERWRITE worker ON DATABASE PASSWORD 'worker-pass' ROLES EDITOR;
