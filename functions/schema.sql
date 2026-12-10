-- D1 database "choir-events", bound to the Pages project as DB. Run once in the D1 console.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL DEFAULT (datetime('now')),  -- UTC
  device TEXT NOT NULL,                        -- random ID made by the browser
  event TEXT NOT NULL,                         -- open | part | play | listen
  song TEXT,                                   -- file name in music/
  part TEXT,                                   -- the singer's part at the time
  detail TEXT,                                 -- JSON: play {mode, tempo, metronome, bar}; listen {seconds}
  site TEXT,                                   -- host name that served the app
  screen TEXT                                  -- phone | desktop
);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);

-- Useful queries
-- Plays per part:           SELECT part, COUNT(*) FROM events WHERE event='play' GROUP BY part ORDER BY 2 DESC;
-- Plays per song:           SELECT song, COUNT(*) FROM events WHERE event='play' GROUP BY song ORDER BY 2 DESC;
-- People (devices) a week:  SELECT strftime('%Y-%W', ts) AS week, COUNT(DISTINCT device) FROM events GROUP BY week;
-- Minutes listened by part: SELECT part, ROUND(SUM(json_extract(detail,'$.seconds'))/60.0) FROM events WHERE event='listen' GROUP BY part;
-- Metronome use:            SELECT json_extract(detail,'$.metronome') AS metro, COUNT(*) FROM events WHERE event='play' GROUP BY metro;
