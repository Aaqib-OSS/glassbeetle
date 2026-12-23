CREATE TABLE tasks (
    id                  TEXT PRIMARY KEY,
    run_id              TEXT REFERENCES runs(id) ON DELETE SET NULL,
    parent_task_id      TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    title               TEXT NOT NULL,
    description         TEXT,
    status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (
                            'pending', 'claimed', 'in_progress', 'blocked',
                            'completed', 'failed', 'cancelled'
                        )),
    assigned_agent_id   TEXT REFERENCES agents(id) ON DELETE SET NULL,
    created_by_agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    result              TEXT,
    error_message       TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);
