CREATE TABLE runs (
    id            TEXT PRIMARY KEY,
    target_type   TEXT NOT NULL CHECK (target_type IN ('agent', 'team')),
    target_id     TEXT NOT NULL,
    project_id    TEXT REFERENCES projects(id) ON DELETE SET NULL,
    chat_id       TEXT REFERENCES chats(id) ON DELETE SET NULL,
    status        TEXT NOT NULL CHECK (status IN (
                      'queued', 'running', 'cancelling',
                      'succeeded', 'failed', 'cancelled'
                  )),
    input         TEXT NOT NULL,                 -- JSON-encoded RunInput payload
    started_at    TEXT,
    ended_at      TEXT,
    error_code    TEXT,
    error_message TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);
