CREATE TABLE run_events (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sequence    INTEGER NOT NULL,
    occurred_at TEXT NOT NULL,
    type        TEXT NOT NULL CHECK (type IN (
                    'run.started', 'run.completed', 'run.failed', 'run.cancelled',
                    'agent.started', 'agent.completed', 'message.created', 'error'
                )),
    payload     TEXT NOT NULL,
    UNIQUE (run_id, sequence)
);
