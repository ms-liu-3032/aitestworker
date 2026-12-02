package com.company.aitest.dsh;

import com.company.aitest.common.BusinessException;
import com.company.aitest.common.CurrentUser;
import com.company.aitest.common.TimeProvider;
import com.company.aitest.generation.session.GenerationCaseLibraryService;
import com.company.aitest.project.ProjectAccessService;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Promotes owned draft mappings in place, retaining every run and frozen version. */
@Service
public class AutomationAssetPromotionService {
    public record Target(Long assetId, Integer versionNo) {}
    public record BatchInput(List<Target> targets) {}
    public record Result(Long assetId, Long formalCaseId, int versionNo) {}
    public record Eligibility(Long assetId, String caseNo, boolean eligible, String reason) {}

    private final AutomationAssetService assets;
    private final GenerationCaseLibraryService cases;
    private final ProjectAccessService access;
    private final JdbcClient jdbc;
    private final JdbcTemplate template;
    private final TimeProvider clock;

    public AutomationAssetPromotionService(AutomationAssetService assets, GenerationCaseLibraryService cases,
            ProjectAccessService access, JdbcClient jdbc, JdbcTemplate template, TimeProvider clock) {
        this.assets = assets;
        this.cases = cases;
        this.access = access;
        this.jdbc = jdbc;
        this.template = template;
        this.clock = clock;
    }

    @Transactional
    public List<Result> promote(Long projectId, BatchInput input, CurrentUser user) {
        access.ensureCanAccess(projectId, user);
        List<Target> targets = normalized(input);
        targets.forEach(target -> jdbc.sql(
                        "SELECT id FROM automation_asset WHERE id=:id AND project_id=:projectId FOR UPDATE")
                .param("id", target.assetId()).param("projectId", projectId).query(Long.class).optional()
                .orElseThrow(() -> new BusinessException("自动化资产 #" + target.assetId() + " 不存在")));
        List<Eligibility> checks = eligibility(projectId, new BatchInput(targets), user);
        List<Eligibility> blocked = checks.stream().filter(item -> !item.eligible()).toList();
        if (!blocked.isEmpty()) throw new BusinessException(blockedMessage(blocked));
        return targets.stream().map(target -> promoteOne(projectId, target, user)).toList();
    }

    public List<Eligibility> eligibility(Long projectId, BatchInput input, CurrentUser user) {
        access.ensureCanAccess(projectId, user);
        List<Target> targets = normalized(input);
        Set<Long> draftIds = new HashSet<>();
        return targets.stream().map(target -> eligibilityOne(projectId, target, user, draftIds)).toList();
    }

    private List<Target> normalized(BatchInput input) {
        if (input == null || input.targets() == null || input.targets().isEmpty() || input.targets().size() > 100)
            throw new BusinessException("每批请选择 1-100 条个人草稿映射");
        Set<Long> seen = new HashSet<>();
        for (Target target : input.targets()) {
            if (target == null || target.assetId() == null || target.assetId() < 1
                    || target.versionNo() == null || target.versionNo() < 1 || !seen.add(target.assetId()))
                throw new BusinessException("批量提交目标无效或重复");
        }
        return input.targets().stream().sorted(Comparator.comparing(Target::assetId)).toList();
    }

    private Eligibility eligibilityOne(Long projectId, Target target, CurrentUser user, Set<Long> draftIds) {
        AutomationAssetService.Asset asset;
        try {
            asset = assets.get(projectId, target.assetId(), user);
        } catch (BusinessException error) {
            return new Eligibility(target.assetId(), null, false, error.getMessage());
        }
        String reason = promotionBlocker(projectId, target, user, asset, draftIds);
        return new Eligibility(asset.id(), asset.caseNo(), reason == null, reason);
    }

    private String promotionBlocker(Long projectId, Target target, CurrentUser user,
            AutomationAssetService.Asset asset, Set<Long> draftIds) {
        if (!"DRAFT".equals(asset.caseKind()) || !user.id().equals(asset.createdBy()))
            return "只能提交本人个人草稿的自动化映射";
        if (!draftIds.add(asset.caseId())) return "同一个人用例草稿被多个已选资产重复关联";
        if (asset.currentVersion() != target.versionNo()) return "页面选择的版本已过期，请刷新后重选";
        if (!"VERIFIED".equals(asset.status())) return "执行映射尚未验证通过";
        if (!"APPROVED".equals(asset.reviewStatus())) return "执行映射尚未审核通过";
        if (asset.caseStale() || asset.caseMissing()) return "关联用例已删除或改版，请重新验证";
        if (asset.latestVersion() > asset.currentVersion()) return "还有待验证候选版，请先处理候选版";
        var draft = jdbc.sql("""
                SELECT case_status, case_title, module_name, precondition, steps, expected_result
                FROM test_case_draft WHERE id=:id AND project_id=:projectId AND created_by=:userId
                """).param("id", asset.caseId()).param("projectId", projectId).param("userId", user.id())
                .query((rs, row) -> new DraftState(rs.getString("case_status"), rs.getString("case_title"),
                        rs.getString("module_name"), rs.getString("precondition"), rs.getString("steps"),
                        rs.getString("expected_result"))).optional();
        if (draft.isEmpty()) return "关联的个人用例草稿不存在";
        if (!Set.of("DRAFT", "SUBMITTED").contains(draft.get().status()))
            return "关联用例草稿已弃用，不能提交";
        List<FormalCase> formal = formalCases(projectId, asset.caseId());
        if ("SUBMITTED".equals(draft.get().status()) && formal.isEmpty())
            return "用例标记为已提交，但正式用例不存在，请先修复用例数据";
        if (!formal.isEmpty()) {
            FormalCase current = formal.get(0);
            if (!sameContent(current, draft.get())) return "正式用例与已验证草稿内容不一致，请重新验证映射";
            int duplicate = jdbc.sql("""
                    SELECT COUNT(*) FROM automation_asset WHERE project_id=:projectId AND case_kind='FORMAL'
                      AND case_id=:caseId AND asset_type=:type
                    """).param("projectId", projectId).param("caseId", current.id)
                    .param("type", asset.assetType()).query(Integer.class).single();
            if (duplicate != 0) return "正式用例已有同类型自动化映射，请先处理重复资产";
        }
        return null;
    }

    private String blockedMessage(List<Eligibility> blocked) {
        String details = blocked.stream().limit(5).map(item ->
                (item.caseNo() == null || item.caseNo().isBlank() ? "资产 #" + item.assetId() : item.caseNo())
                        + "：" + item.reason()).reduce((left, right) -> left + "；" + right).orElse("");
        return "已选资产中有 " + blocked.size() + " 项不能提交。" + details
                + (blocked.size() > 5 ? "；其余 " + (blocked.size() - 5) + " 项请刷新页面查看" : "");
    }

    private Result promoteOne(Long projectId, Target target, CurrentUser user) {
        var asset = assets.get(projectId, target.assetId(), user);
        String draftStatus = jdbc.sql("""
                SELECT case_status FROM test_case_draft
                WHERE id=:id AND project_id=:projectId AND created_by=:userId FOR UPDATE
                """).param("id", asset.caseId()).param("projectId", projectId)
                .param("userId", user.id()).query(String.class).optional()
                .orElseThrow(() -> new BusinessException("关联的个人用例草稿不存在"));
        if (!"SUBMITTED".equals(draftStatus)) cases.submitToFormal(projectId, asset.caseId(), user);
        List<FormalCase> formal = formalCases(projectId, asset.caseId());
        if (formal.isEmpty()) throw new BusinessException("正式用例未找到，请检查草稿提交结果");
        FormalCase c = formal.get(0);
        if (!sameContent(c, new DraftState(draftStatus, c.draftTitle, c.draftModule,
                c.draftPrecondition, c.draftSteps, c.draftExpected)))
            throw new BusinessException("正式用例与已验证草稿内容不一致，请重新验证映射");
        int duplicate = jdbc.sql("""
                SELECT COUNT(*) FROM automation_asset WHERE project_id=:projectId AND case_kind='FORMAL'
                  AND case_id=:caseId AND asset_type=:type
                """).param("projectId", projectId).param("caseId", c.id)
                .param("type", asset.assetType()).query(Integer.class).single();
        if (duplicate != 0) throw new BusinessException("正式用例已有同类型自动化映射，请先处理重复资产");
        assets.rebindCaseNo(asset.id(), c.caseNo, asset.assetType());
        template.update("""
                UPDATE automation_asset SET case_kind='FORMAL', case_id=?, source_case_version=?,
                    promoted_from_draft_id=?, promoted_by=?, promoted_at=?, updated_at=? WHERE id=?
                """, c.id, c.version, asset.caseId(), user.id(), clock.now(), clock.now(), asset.id());
        return new Result(asset.id(), c.id, asset.currentVersion());
    }

    private List<FormalCase> formalCases(Long projectId, Long draftId) {
        return jdbc.sql("""
                SELECT c.id, c.version, c.case_no, c.case_title, c.module_name, c.precondition, c.steps, c.expected_result,
                       d.case_title draft_title, d.module_name draft_module, d.precondition draft_precondition,
                       d.steps draft_steps, d.expected_result draft_expected
                FROM test_case_asset c JOIN test_case_draft d ON d.id=c.source_draft_id
                WHERE c.project_id=:projectId AND d.id=:draftId AND c.case_status='SUBMITTED'
                  AND c.deprecated_at IS NULL ORDER BY c.id DESC LIMIT 1
                """).param("projectId", projectId).param("draftId", draftId)
                .query((rs, row) -> new FormalCase(rs.getLong("id"), rs.getInt("version"), rs.getString("case_no"),
                        rs.getString("case_title"), rs.getString("module_name"), rs.getString("precondition"),
                        rs.getString("steps"), rs.getString("expected_result"), rs.getString("draft_title"),
                        rs.getString("draft_module"), rs.getString("draft_precondition"),
                        rs.getString("draft_steps"), rs.getString("draft_expected"))).list();
    }

    private boolean sameContent(FormalCase formal, DraftState draft) {
        return Objects.equals(formal.title, draft.title) && Objects.equals(formal.module, draft.module)
                && Objects.equals(formal.precondition, draft.precondition)
                && Objects.equals(formal.steps, draft.steps) && Objects.equals(formal.expected, draft.expected);
    }

    private record FormalCase(long id, int version, String caseNo, String title, String module, String precondition,
                              String steps, String expected, String draftTitle, String draftModule,
                              String draftPrecondition, String draftSteps, String draftExpected) {}
    private record DraftState(String status, String title, String module, String precondition,
                              String steps, String expected) {}
}
