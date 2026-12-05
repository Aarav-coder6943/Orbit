-- ORBIT structured store (D1/SQLite).
-- Records = the inbox/projects/commitments data that used to live in markdown.

CREATE TABLE IF NOT EXISTS records (
  id          TEXT PRIMARY KEY,          -- sequential: orbit-capture-0001, orbit-project-0001…
  kind        TEXT NOT NULL CHECK (kind IN ('capture','project','commitment')),
  body        TEXT NOT NULL,             -- verbatim fact or description
  project     TEXT,                      -- optional link to a project id
  due_date    TEXT,                      -- ONLY ever set from an explicit user-stated date
  source      TEXT NOT NULL,             -- e.g. telegram:9023380742
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','done','archived')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_records_kind   ON records(kind, status);
CREATE INDEX IF NOT EXISTS idx_records_proj   ON records(project);

-- Conversation history (capped per chat by the worker).
CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id     INTEGER NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content     TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id);

-- Sequential ID counters.
CREATE TABLE IF NOT EXISTS counters (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);

-- Interest tracking: repeated research topics, tallied by the agent.
CREATE TABLE IF NOT EXISTS interests (
  topic     TEXT PRIMARY KEY,
  count     INTEGER NOT NULL DEFAULT 1,
  last_seen TEXT NOT NULL
);

-- Key/value meta (home chat id, seeded flags…).
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
