-- The natural key of a session, so /api/import skips rows first created through the API (TN1-S17).
CREATE UNIQUE INDEX sessions_natural_key ON sessions (started_at, kind, mode);
