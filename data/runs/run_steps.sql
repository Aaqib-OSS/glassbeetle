CREATE TABLE run_steps (
    id             TEXT PRIMARY KEY,
    run_id         TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    sequence       INTEGER NOT NULL,
    parent_step_id TEXT REFERENCES run_steps(id) ON DELETE SET NULL,
    agent_id       TEXT REFERENCES agents(id) ON DELETE SET NULL,
    model_id       TEXT REFERENCES models(id) ON DELETE SET NULL,
    type           TEXT NOT NULL CHECK (type IN ('completion', 'delegation', 'tool_call')),
    status         TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'cancelled')),
    started_at     TEXT NOT NULL,
    ended_at       TEXT,
    input_tokens   INTEGER,
    output_tokens  INTEGER,
    cost_usd       REAL,
    summary        TEXT,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL,
    UNIQUE (run_id, sequence)
);
