CREATE INDEX idx_runs_status ON runs(status);
CREATE INDEX idx_runs_target ON runs(target_type, target_id);
CREATE INDEX idx_runs_project_id ON runs(project_id);
CREATE INDEX idx_runs_chat_id ON runs(chat_id);
CREATE INDEX idx_run_events_run_id_sequence ON run_events(run_id, sequence);
CREATE INDEX idx_run_events_type ON run_events(type);
CREATE INDEX idx_run_events_occurred_at ON run_events(occurred_at);
