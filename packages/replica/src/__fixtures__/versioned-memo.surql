-- A table delivered by rows like `memo`, its version in a column of another name, `revision`,
-- so that a spec of the row store proves each write moves the column the replica metadata names.
DEFINE TABLE OVERWRITE versioned_memo SCHEMAFULL PERMISSIONS NONE;

DEFINE FIELD OVERWRITE author ON versioned_memo TYPE record<member> READONLY;
DEFINE FIELD OVERWRITE body ON versioned_memo TYPE string;
DEFINE FIELD OVERWRITE tag ON versioned_memo TYPE option<string>;
DEFINE FIELD OVERWRITE revision ON versioned_memo TYPE int DEFAULT 0;
DEFINE FIELD OVERWRITE row_stamps ON versioned_memo TYPE option<object> FLEXIBLE;
DEFINE FIELD OVERWRITE body_doc ON versioned_memo TYPE option<bytes>;
