-- Uploads, when FILES_STORE=db.
CREATE TABLE file_blobs (
  storage_key text PRIMARY KEY,
  data bytea NOT NULL
);
