-- Usage metrics for Zoom Montage (Cloudflare D1, binding name DB).
-- Apply once:  npx wrangler d1 execute zoom-montage-metrics --remote --file=schema/metrics.sql
-- Safe to run again: every statement is IF NOT EXISTS.

-- One row per counted event. The key is "<type>:<client event id>", so a retried
-- request with the same id is ignored (INSERT OR IGNORE) and never counted twice.
-- Nothing else is stored: no IP, user agent, location, file name or media.
CREATE TABLE IF NOT EXISTS events (
  key  TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  day  TEXT NOT NULL              -- UTC date, YYYY-MM-DD
) WITHOUT ROWID;

-- Per-day totals, kept in step by the trigger below so the stats view reads a few
-- rows instead of scanning every event.
CREATE TABLE IF NOT EXISTS daily_counts (
  day  TEXT NOT NULL,
  type TEXT NOT NULL,
  n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, type)
) WITHOUT ROWID;

-- Fires only when a new event row is really inserted (not for ignored duplicates),
-- in the same statement, so a count can't be lost between the two tables.
CREATE TRIGGER IF NOT EXISTS count_event AFTER INSERT ON events
BEGIN
  INSERT INTO daily_counts (day, type, n) VALUES (NEW.day, NEW.type, 1)
  ON CONFLICT (day, type) DO UPDATE SET n = n + 1;
END;
