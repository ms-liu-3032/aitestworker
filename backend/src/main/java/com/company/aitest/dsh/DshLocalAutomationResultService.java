package com.company.aitest.dsh;

import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import com.company.aitest.common.BusinessException;
import com.company.aitest.common.CurrentUser;
import com.company.aitest.common.TimeProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Records only the outcome and file digests. Raw evidence and PDFs stay on the DSH client. */
@Service
public class DshLocalAutomationResultService {
    private final AutomationAssetService assets;
    private final JdbcClient jdbc;
    private final JdbcTemplate template;
    private final TimeProvider clock;

    public DshLocalAutomationResultService(AutomationAssetService assets, JdbcClient jdbc,
            JdbcTemplate template, TimeProvider clock) {
        this.assets = assets;
        this.jdbc = jdbc;
        this.template = template;
        this.clock = clock;
    }

    public record Input(int versionNo, String localRunId, String result, long durationMs,
                        String reportSha256, String traceSha256, String screenshotSha256) {}
    public record Outcome(Long id, Long assetId, int versionNo, String localRunId,
                          String result, long durationMs, String reportSha256,
                          String traceSha256, String screenshotSha256, LocalDateTime createdAt,
                          Long runId) {}

    @Transactional
    public Outcome record(Long projectId, Long assetId, Input input, CurrentUser user) {
        var asset = assets.get(projectId, assetId, user);
        if (input == null || input.versionNo() < 1 || input.versionNo() > asset.latestVersion())
            throw new BusinessException("执行映射版本无效");
        assets.version(projectId, assetId, input.versionNo(), user);
        try { UUID.fromString(input.localRunId()); }
        catch (Exception error) { throw new BusinessException("本地运行 ID 无效"); }
        if (input.result() == null || !Set.of("PASS", "ASSERTION_FAILURE", "LOCATOR_FAILURE", "DATA_FAILURE", "ENVIRONMENT_FAILURE", "OTHER_FAILURE")
                .contains(input.result()) || input.durationMs() < 0 || input.durationMs() > 86_400_000L
                || !digest(input.reportSha256()) || input.traceSha256() != null && !digest(input.traceSha256())
                || input.screenshotSha256() != null && !digest(input.screenshotSha256()))
            throw new BusinessException("本地结果摘要无效");
        jdbc.sql("SELECT id FROM automation_asset WHERE id=:assetId FOR UPDATE")
                .param("assetId", assetId).query(Long.class).single();
        Outcome previous = byRunId(projectId, input.localRunId(), user);
        if (previous != null) {
            if (!previous.assetId().equals(assetId) || previous.versionNo() != input.versionNo()
                    || !previous.result().equals(input.result()) || previous.durationMs() != input.durationMs()
                    || !previous.reportSha256().equals(input.reportSha256())
                    || !java.util.Objects.equals(previous.traceSha256(), input.traceSha256())
                    || !java.util.Objects.equals(previous.screenshotSha256(), input.screenshotSha256()))
                throw new BusinessException("同一本地运行 ID 的结果摘要不一致");
            return previous;
        }
        template.update("""
            INSERT INTO dsh_local_automation_result(project_id, asset_id, version_no, local_run_id,
                result, duration_ms, report_sha256, trace_sha256, screenshot_sha256, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, projectId, assetId, input.versionNo(), input.localRunId(), input.result(),
                input.durationMs(), input.reportSha256(), input.traceSha256(), input.screenshotSha256(),
                user.id(), clock.now());
        assets.recordLocalRun(projectId, assetId, new AutomationAssetService.RunInput(
            input.localRunId(), input.versionNo(), input.result(), input.durationMs(),
            null, null, null, null, null), user);
        return byRunId(projectId, input.localRunId(), user);
    }

    public List<Outcome> list(Long projectId, Long assetId, CurrentUser user) {
        assets.get(projectId, assetId, user);
        return jdbc.sql("""
            SELECT l.id, l.asset_id, l.version_no, l.local_run_id, l.result, l.duration_ms, l.report_sha256,
                l.trace_sha256, l.screenshot_sha256, l.created_at, r.id AS run_id
            FROM dsh_local_automation_result l
            LEFT JOIN automation_run r ON r.asset_id=l.asset_id AND BINARY r.request_key=BINARY l.local_run_id
            WHERE l.project_id=:projectId AND l.asset_id=:assetId AND l.created_by=:userId
            ORDER BY l.id DESC LIMIT 200
            """).param("projectId", projectId).param("assetId", assetId).param("userId", user.id())
            .query((rs, row) -> new Outcome(rs.getLong("id"), rs.getLong("asset_id"), rs.getInt("version_no"),
                rs.getString("local_run_id"), rs.getString("result"), rs.getLong("duration_ms"),
                rs.getString("report_sha256"), rs.getString("trace_sha256"),
                rs.getString("screenshot_sha256"), rs.getObject("created_at", LocalDateTime.class),
                rs.getObject("run_id", Long.class))).list();
    }

    private Outcome byRunId(Long projectId, String localRunId, CurrentUser user) {
        return jdbc.sql("""
            SELECT l.id, l.asset_id, l.version_no, l.local_run_id, l.result, l.duration_ms, l.report_sha256,
                l.trace_sha256, l.screenshot_sha256, l.created_at, r.id AS run_id
            FROM dsh_local_automation_result l
            LEFT JOIN automation_run r ON r.asset_id=l.asset_id AND BINARY r.request_key=BINARY l.local_run_id
            WHERE l.project_id=:projectId AND l.local_run_id=:localRunId AND l.created_by=:userId
            """).param("projectId", projectId).param("localRunId", localRunId).param("userId", user.id())
            .query((rs, row) -> new Outcome(rs.getLong("id"), rs.getLong("asset_id"), rs.getInt("version_no"),
                rs.getString("local_run_id"), rs.getString("result"), rs.getLong("duration_ms"),
                rs.getString("report_sha256"), rs.getString("trace_sha256"),
                rs.getString("screenshot_sha256"), rs.getObject("created_at", LocalDateTime.class),
                rs.getObject("run_id", Long.class))).optional().orElse(null);
    }

    private static boolean digest(String value) { return value != null && value.matches("[a-f0-9]{64}"); }
}
