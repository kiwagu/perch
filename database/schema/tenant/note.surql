-- Notes of the organisation: read by every admin and member, delivered to each device by
-- rows. A note names the member who wrote it; a member edits and deletes only the notes it
-- wrote, an admin any note; the gateway refuses what the rules below forbid. On the server
-- nobody but the gateway reads or writes the table. Its last three fields are the row path's
-- own: the version the server gives every write, the stamp of each plain field's last write,
-- and the text's own mergeable document.

-- @region tenant
-- @id nte
-- @owner author
-- @read admin, member
-- @can member create, update:own, delete:own
-- @can admin create, update, delete
DEFINE TABLE OVERWRITE note SCHEMAFULL PERMISSIONS NONE;

-- @readonly
DEFINE FIELD OVERWRITE author ON note TYPE record<member>;
-- @crdt text
DEFINE FIELD OVERWRITE text ON note TYPE string
  ASSERT string::len($value) > 0
  AND string::len($value) <= $note_text_max_length;
-- @readonly
DEFINE FIELD OVERWRITE created_at ON note TYPE datetime
  DEFAULT time::now()
  READONLY;
DEFINE FIELD OVERWRITE row_version ON note TYPE int DEFAULT 0;
DEFINE FIELD OVERWRITE row_stamps ON note TYPE option<object> FLEXIBLE;
DEFINE FIELD OVERWRITE text_doc ON note TYPE option<bytes>;
