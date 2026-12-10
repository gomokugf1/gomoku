-- Complete PostgreSQL schema for Gomoku.
--
-- The server creates all of this itself at start, so you normally do not need this
-- file. Use it if you want to prepare the database by hand (or inspect it):
--
--   createdb gomoku
--   psql -d gomoku -f schema.sql
--
-- It is safe to run again: everything uses IF NOT EXISTS / OR REPLACE.

-- ---------- accounts (server/auth.js) ----------
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  email         TEXT,                       -- checked with a one-time code at signup
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower ON users (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower ON users (lower(email)) WHERE email IS NOT NULL;

-- ---------- Elo ratings and the game log (server/ratings.js) ----------
CREATE TABLE IF NOT EXISTS ratings (
  username_key TEXT PRIMARY KEY,             -- lowercase name
  username     TEXT NOT NULL,
  elo          INTEGER NOT NULL DEFAULT 1000,
  wins         INTEGER NOT NULL DEFAULT 0,
  losses       INTEGER NOT NULL DEFAULT 0,
  draws        INTEGER NOT NULL DEFAULT 0,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ranked_games (
  id           TEXT PRIMARY KEY,
  played_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  black        TEXT NOT NULL,
  white        TEXT NOT NULL,
  score_black  REAL NOT NULL,               -- 1 black won, 0 white won, 0.5 draw
  black_before INTEGER NOT NULL,
  black_after  INTEGER NOT NULL,
  white_before INTEGER NOT NULL,
  white_after  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ranked_games_played_at ON ranked_games (played_at DESC);

CREATE OR REPLACE VIEW leaderboard AS
  SELECT rank() OVER (ORDER BY elo DESC, wins DESC, losses ASC) AS rank,
         username, elo, wins, losses, draws,
         (wins + losses + draws) AS games,
         ROUND(100.0 * wins / NULLIF(wins + losses + draws, 0), 1) AS win_percent,
         updated_at
  FROM ratings
  WHERE (wins + losses + draws) > 0
  ORDER BY rank, username;

-- ---------- profile pictures (server/profiles.js) ----------
CREATE TABLE IF NOT EXISTS profiles (
  username_key TEXT PRIMARY KEY,
  avatar_id    TEXT NOT NULL,               -- "p1" ... "p24"
  updated_at   BIGINT NOT NULL
);

-- ---------- friends (server/friends.js) ----------
CREATE TABLE IF NOT EXISTS friend_names (
  username_key TEXT PRIMARY KEY,
  username     TEXT NOT NULL               -- the spelling the player uses
);

CREATE TABLE IF NOT EXISTS friendships (
  a TEXT NOT NULL,                          -- lowercase names, a < b
  b TEXT NOT NULL,
  PRIMARY KEY (a, b),
  CHECK (a < b)
);

CREATE TABLE IF NOT EXISTS friend_requests (
  from_key TEXT NOT NULL,
  to_key   TEXT NOT NULL,
  at       BIGINT NOT NULL,
  PRIMARY KEY (from_key, to_key)
);

-- ---------- mutes and bans (server/moderation.js) ----------
CREATE TABLE IF NOT EXISTS moderation (
  username_key TEXT PRIMARY KEY,
  muted_until  BIGINT,
  muted_by     TEXT,
  muted_at     BIGINT,
  mute_reason  TEXT,
  banned       BOOLEAN NOT NULL DEFAULT FALSE,
  banned_by    TEXT,
  banned_at    BIGINT,
  ban_reason   TEXT,
  updated_at   BIGINT NOT NULL
);

-- ---------- player feedback (server/feedback.js) ----------
CREATE TABLE IF NOT EXISTS feedback (
  id           TEXT PRIMARY KEY,
  username_key TEXT NOT NULL,
  username     TEXT NOT NULL,
  kind         TEXT NOT NULL,               -- bug | add | remove | other
  text         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'open', -- open | done | hidden
  created_at   BIGINT NOT NULL,
  updated_at   BIGINT NOT NULL
);

-- ---------- what's new (server/changelog.js) ----------
CREATE TABLE IF NOT EXISTS changelog (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
