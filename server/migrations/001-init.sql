CREATE TABLE sessions (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind               TEXT    NOT NULL CHECK (kind IN ('focus','break')),
  mode               TEXT    NOT NULL DEFAULT 'timer' CHECK (mode IN ('timer','stopwatch')),
  planned_seconds    INTEGER CHECK (planned_seconds > 0),          -- NULL for the stopwatch
  tag                TEXT CHECK (tag IS NULL OR length(tag) BETWEEN 1 AND 40),
  started_at         BIGINT  NOT NULL,                              -- epoch ms
  ended_at           BIGINT,
  status             TEXT    NOT NULL CHECK (status IN ('running','paused','finished','stopped')),
  focused_ms         BIGINT  NOT NULL DEFAULT 0,
  pause_count        INTEGER NOT NULL DEFAULT 0,
  paused_ms          BIGINT  NOT NULL DEFAULT 0,
  segment_started_at BIGINT,
  paused_at          BIGINT,
  local_date         DATE    NOT NULL,
  local_hour         SMALLINT NOT NULL CHECK (local_hour BETWEEN 0 AND 23),
  local_weekday      SMALLINT NOT NULL CHECK (local_weekday BETWEEN 1 AND 7),
  import_key         TEXT UNIQUE,                                   -- set by /api/import, makes it idempotent
  CHECK ((mode = 'stopwatch') = (planned_seconds IS NULL)),
  CHECK (mode = 'timer' OR kind = 'focus')
);
CREATE INDEX sessions_local_date ON sessions (local_date);
CREATE UNIQUE INDEX sessions_one_open ON sessions ((true)) WHERE status IN ('running','paused');

CREATE TABLE events (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         BIGINT NOT NULL,                 -- epoch ms, client clock
  name       TEXT   NOT NULL,                 -- one of § 5.4
  page       TEXT   NOT NULL CHECK (page IN ('timer','dashboard')),
  session_id BIGINT REFERENCES sessions(id) ON DELETE SET NULL,
  payload    JSONB  NOT NULL DEFAULT '{}' CHECK (pg_column_size(payload) <= 2048),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX events_at ON events (at);
