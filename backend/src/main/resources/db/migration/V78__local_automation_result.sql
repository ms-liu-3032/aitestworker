CREATE TABLE dsh_local_automation_result (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    project_id BIGINT NOT NULL,
    asset_id BIGINT NOT NULL,
    version_no INT NOT NULL,
    local_run_id CHAR(36) NOT NULL,
    result VARCHAR(32) NOT NULL,
    duration_ms BIGINT NOT NULL,
    report_sha256 CHAR(64) NOT NULL,
    trace_sha256 CHAR(64) NULL,
    screenshot_sha256 CHAR(64) NULL,
    created_by BIGINT NOT NULL,
    created_at DATETIME(6) NOT NULL,
    UNIQUE KEY uk_dsh_local_run (project_id, local_run_id),
    KEY idx_dsh_local_asset (project_id, asset_id, created_at)
);
