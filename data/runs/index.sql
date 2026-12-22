CREATE INDEX idx_runs_status ON runs(status);
CREATE INDEX idx_runs_target ON runs(target_type, target_id);
CREATE INDEX idx_runs_project_id ON runs(project_id);
CREATE INDEX idx_runs_chat_id ON runs(chat_id);
