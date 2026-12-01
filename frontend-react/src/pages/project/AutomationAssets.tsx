import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import {
  approveAutomationVersion, batchApproveAutomationVersions, batchApproveSystemAutomation,
  batchPromoteAutomationDrafts, batchPublishAutomationAssets,
  batchRequestSystemAutomation, archiveAutomationAsset, discardAutomationCandidate,
  getAutomationApiEvidence, getAutomationVersion, getAutomationAsset, getAutomationPermissions, listAutomationAssetsPage,
  listAutomationPublications, listAutomationAdoptions, requestSystemAutomationPublication, reviewSystemAutomationPublication,
  withdrawAutomationPublication, listAutomationRuns,
  proposeAutomationVersion, publishAutomationAsset, unblockAutomationAsset,
  listUiCoverageTasks, confirmUiCoverageTask, listPendingUiExecutionRules, approveUiExecutionRule,
  type AutomationApiEvidence, type AutomationAsset, type AutomationRun, type AutomationVersion,
  type UiCoverageVerdict, type UiExecutionRule, type AutomationPublication, type AutomationAdoption,
} from '../../services/api';

const colors: Record<string, string> = {
  VERIFIED: 'bg-green-50 text-green-700', DRAFT: 'bg-gray-100 text-gray-600',
  DEGRADED: 'bg-amber-50 text-amber-700', BLOCKED: 'bg-red-50 text-red-700',
  ARCHIVED: 'bg-gray-200 text-gray-600',
};

function navigationInfo(mapping: Record<string, unknown>) {
  const value = mapping.navigation;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const anchor = value as { entryPage?: unknown; steps?: unknown; arrival?: unknown };
  if (typeof anchor.entryPage !== 'string' || !Array.isArray(anchor.steps)) return null;
  return { entryPage: anchor.entryPage, targetPage: String(mapping.page || ''), steps: anchor.steps.length };
}

function approvalBlocker(asset: AutomationAsset): string | null {
  if (asset.caseMissing) return '关联用例已不存在；请舍弃此资产并为现有用例建立映射';
  if (asset.caseStale) return '关联用例已改版；须生成候选版并重新执行验证';
  if (asset.status === 'BLOCKED') return '资产已阻断；须先人工解除并重新验证';
  if (asset.status === 'DEGRADED') return asset.latestVersion > asset.currentVersion
    ? `定位失效；请在 DSH 验证候选 v${asset.latestVersion}` : '定位失效；请修复映射并重新验证';
  if (asset.status === 'DRAFT') return asset.latestVersion > asset.currentVersion
    ? `请在 DSH 验证候选 v${asset.latestVersion}` : '执行映射尚未验证通过';
  if (asset.status === 'ARCHIVED') return '资产已舍弃';
  if (asset.status !== 'VERIFIED') return '执行映射尚未验证通过';
  return null;
}

function publicationBlocker(asset: AutomationAsset): string | null {
  const blocker = approvalBlocker(asset);
  if (blocker) return blocker;
  if (asset.reviewStatus !== 'APPROVED') return '执行映射须先审核通过';
  if (asset.caseKind !== 'FORMAL') return '个人草稿须先提交正式用例';
  if (asset.caseUnavailable) return '正式用例未提交或已废弃，不能发布';
  if (asset.reusablePublicationId) return `当前 v${asset.currentVersion} 已发布复用版 #${asset.reusablePublicationId}`;
  return null;
}

function promotionBlocker(asset: AutomationAsset): string | null {
  const blocker = approvalBlocker(asset);
  if (blocker) return blocker;
  if (asset.caseKind !== 'DRAFT') return '已属于项目正式用例';
  if (asset.reviewStatus !== 'APPROVED') return '请先审核执行映射';
  if (asset.latestVersion > asset.currentVersion) return '请先处理待验证候选版';
  return null;
}

function systemRequestBlocker(asset: AutomationAsset): string | null {
  const blocker = approvalBlocker(asset);
  if (blocker) return blocker;
  if (!asset.reusablePublicationId) return '请先发布跨项目复用版';
  if (asset.systemPublicationId) return '系统级已生效';
  if (asset.systemRequestId) return '系统级申请待审核';
  return null;
}

type SelectionMode = 'PROMOTE' | 'REVIEW' | 'PUBLISH' | 'SYSTEM' | 'SYSTEM_REVIEW';
type AutomationPermissions = { canManage: boolean; canReviewSystem: boolean };
type BatchSelection = { assetId: number; versionNo: number; publicationId?: number };

const BATCH_LIMIT = 100;
const AUXILIARY_PAGE_SIZE = 5;

function selectionBlocker(asset: AutomationAsset, mode: SelectionMode): string | null {
  if (mode === 'PROMOTE') return promotionBlocker(asset);
  if (mode === 'REVIEW') return approvalBlocker(asset) || (asset.reviewStatus === 'PENDING' ? null : '当前版本无需审核');
  if (mode === 'PUBLISH') return publicationBlocker(asset);
  if (mode === 'SYSTEM_REVIEW') return asset.systemRequestId ? null : '没有系统级待审申请';
  return systemRequestBlocker(asset);
}

function permissionBlocker(asset: AutomationAsset, mode: SelectionMode, permissions: AutomationPermissions): string | null {
  if (mode === 'PROMOTE') return null;
  if (mode === 'REVIEW') return permissions.canManage || asset.caseKind === 'DRAFT'
    ? null : '只有项目负责人或管理员可以审核正式用例映射';
  if (mode === 'SYSTEM_REVIEW') return permissions.canReviewSystem ? null : '只有系统管理员可以审核系统级申请';
  return permissions.canManage ? null : '只有项目负责人或管理员可以执行此批量操作';
}

function rowSelectionBlocker(asset: AutomationAsset, mode: SelectionMode, permissions: AutomationPermissions) {
  return selectionBlocker(asset, mode) || permissionBlocker(asset, mode, permissions);
}

function batchSelectionOf(asset: AutomationAsset): BatchSelection {
  return { assetId: asset.id, versionNo: asset.currentVersion,
    ...(asset.systemRequestId ? { publicationId: asset.systemRequestId } : {}) };
}

const selectionGuidance: Record<SelectionMode, { title: string; description: string }> = {
  PROMOTE: { title: '提交项目正式资产', description: '仅可选择已验证、已审核的个人草稿；提交后项目成员可以查看。' },
  REVIEW: { title: '审核待审映射', description: '仅可选择已验证且当前版本待审核的映射；可跨页选择，最多 100 项。' },
  PUBLISH: { title: '发布跨项目复用版', description: '仅可选择已审核的项目正式用例映射；发布后其他项目可以检索和采用冻结版本。' },
  SYSTEM: { title: '申请系统级资产', description: '仅可选择已发布的跨项目复用版；提交后等待系统管理员审核。' },
  SYSTEM_REVIEW: { title: '审核系统级申请', description: '仅可选择已有系统级待审申请的资产；通过后成为全局可复用资产。' },
};

function executionStatusLabel(status: string) {
  return ({ VERIFIED: '已验证', DRAFT: '待验证', DEGRADED: '需要修复', BLOCKED: '已阻断', ARCHIVED: '已舍弃' } as Record<string, string>)[status] || status;
}

function checkKindLabel(kind: string) {
  return ({ FIELD_PAIR: '字段正反例检查', RUN_ASSERTION: '运行结果断言', REQUIRED_FIELD: '必填项检查' } as Record<string, string>)[kind] || '通用 UI 检查';
}

function applicabilityLabel(value: string) {
  return ({ UNKNOWN: '待人工判断是否适用', APPLICABLE: '本轮适用', NOT_APPLICABLE: '本轮不适用' } as Record<string, string>)[value] || value;
}

function coverageStatusLabel(value: string) {
  return ({ COVERED: '已有合格运行结果', PENDING: '待执行并补充结果', UNCOVERED: '尚未覆盖',
    UNKNOWN: '待核实', NOT_APPLICABLE: '本轮不适用' } as Record<string, string>)[value] || value;
}

function coverageConfirmationBlockers(task: UiCoverageVerdict) {
  const messages: string[] = [];
  const unknownRules = task.rules.filter(rule => rule.applicability === 'UNKNOWN');
  const rulesWithoutScenarios = task.rules.filter(rule => rule.applicability === 'APPLICABLE'
    && !task.obligations.some(item => item.ruleCode === rule.ruleCode));
  const unknownScenarios = task.obligations.filter(item => item.applicability === 'UNKNOWN');
  if (unknownRules.length) messages.push(`还有 ${unknownRules.length} 条规则未判断是否适用`);
  if (rulesWithoutScenarios.length) messages.push(`规则 ${rulesWithoutScenarios.map(rule => rule.ruleCode).join('、')} 已判定适用，但还没有对应测试场景`);
  if (unknownScenarios.length) messages.push(`还有 ${unknownScenarios.length} 个测试场景未判断是否适用`);
  return messages;
}

export default function AutomationAssets() {
  const { projectId } = useParams<{ projectId: string }>();
  const [params] = useSearchParams();
  const requestedAssetId = Number(params.get('assetId'));
  const openedFromLink = useRef<number | null>(null);
  const project = Number(projectId);
  const { showToast } = useApp();
  const [items, setItems] = useState<AutomationAsset[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [publications, setPublications] = useState<AutomationPublication[]>([]);
  const [adoptions, setAdoptions] = useState<Record<number, AutomationAdoption[]>>({});
  const [permissions, setPermissions] = useState({ canManage: false, canReviewSystem: false });
  const [selected, setSelected] = useState<AutomationAsset | null>(null);
  const [version, setVersion] = useState<AutomationVersion | null>(null);
  const [candidate, setCandidate] = useState<AutomationVersion | null>(null);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [apiEvidence, setApiEvidence] = useState<AutomationApiEvidence | null>(null);
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'UI' | 'API'>('ALL');
  const [scopeFilter, setScopeFilter] = useState<'ALL' | 'PROJECT' | 'REUSABLE' | 'SYSTEM' | 'PENDING_SYSTEM'>('ALL');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editJson, setEditJson] = useState('');
  const [changeReason, setChangeReason] = useState('');
  const [batchSelection, setBatchSelection] = useState<Record<number, BatchSelection>>({});
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('PROMOTE');
  const [coverageTasks, setCoverageTasks] = useState<UiCoverageVerdict[]>([]);
  const [pendingRules, setPendingRules] = useState<UiExecutionRule[]>([]);
  const [coveragePage, setCoveragePage] = useState(1);
  const [rulePage, setRulePage] = useState(1);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [result, coverage, rules, allowed] = await Promise.all([listAutomationAssetsPage(project, page, 50, scopeFilter, typeFilter),
        listUiCoverageTasks(project).catch(() => [] as UiCoverageVerdict[]),
        listPendingUiExecutionRules(project).catch(() => [] as UiExecutionRule[]),
        getAutomationPermissions(project)]);
      setPermissions(allowed);
      setItems(result.items);
      setTotal(result.total);
      setCoverageTasks(coverage);
      setPendingRules(rules);
      setCoveragePage(value => Math.min(value, Math.max(1, Math.ceil(coverage.length / AUXILIARY_PAGE_SIZE))));
      setRulePage(value => Math.min(value, Math.max(1, Math.ceil(rules.length / AUXILIARY_PAGE_SIZE))));
      setBatchSelection(previous => {
        const next = { ...previous };
        result.items.forEach(asset => {
          if (!next[asset.id]) return;
          if (rowSelectionBlocker(asset, selectionMode, allowed)) delete next[asset.id];
          else next[asset.id] = batchSelectionOf(asset);
        });
        return next;
      });
    }
    catch (error: any) { showToast(error.message || '加载自动化资产失败', 'error'); }
    finally { setLoading(false); }
  }, [project, page, scopeFilter, typeFilter, showToast, selectionMode]);

  useEffect(() => { refresh(); }, [refresh]);

  const open = async (asset: AutomationAsset) => {
    setSelected(asset);
    setEditing(false);
    setVersion(null);
    setCandidate(null);
    setRuns([]);
    setApiEvidence(null);
    setPublications([]);
    setAdoptions({});
    try {
      const [current, history, pending, published] = await Promise.all([
        getAutomationVersion(project, asset.id, asset.currentVersion),
        listAutomationRuns(project, asset.id),
        asset.latestVersion > asset.currentVersion
          ? getAutomationVersion(project, asset.id, asset.latestVersion) : Promise.resolve(null),
        listAutomationPublications(project, asset.id),
      ]);
      setPublications(published);
      setVersion(current);
      setCandidate(pending);
      setEditJson(JSON.stringify(current.mapping, null, 2));
      setRuns(history);
    } catch (error: any) { showToast(error.message || '加载版本或运行记录失败', 'error'); }
  };

  useEffect(() => {
    if (loading || requestedAssetId <= 0 || openedFromLink.current === requestedAssetId) return;
    const target = items.find(item => item.id === requestedAssetId);
    openedFromLink.current = requestedAssetId;
    if (target) void open(target);
    else void getAutomationAsset(project, requestedAssetId).then(open)
      .catch((error: Error) => showToast(error.message || '资产不存在或无权查看', 'error'));
  }, [loading, items, requestedAssetId, project, showToast]);

  const showApiEvidence = async (assetId: number, evidenceId: number) => {
    try { setApiEvidence(await getAutomationApiEvidence(project, assetId, evidenceId)); }
    catch (error: any) { showToast(error.message || '加载接口证据失败', 'error'); }
  };

  const revise = async () => {
    if (!selected || !version) return;
    let mapping: Record<string, unknown>;
    try { mapping = JSON.parse(editJson); }
    catch { showToast('映射内容不是有效 JSON', 'error'); return; }
    setBusy(true);
    try {
      const candidate = await proposeAutomationVersion(project, selected.id, {
        requestKey: globalThis.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        expectedVersion: selected.currentVersion, changeReason, mapping,
      });
      showToast(`修订候选 v${candidate.versionNo} 已保存，请在 DSH 执行验证`);
      setEditing(false);
      await refresh();
    } catch (error: any) { showToast(error.message || '修订失败', 'error'); }
    finally { setBusy(false); }
  };

  const revalidateCase = async () => {
    if (!selected || !version || !selected.caseNo || selected.caseMissing || candidate?.status === 'DRAFT') return;
    const mapping = { ...version.mapping, caseNo: selected.caseNo } as Record<string, unknown>;
    setBusy(true);
    try {
      const next = await proposeAutomationVersion(project, selected.id, {
        requestKey: globalThis.crypto?.randomUUID?.() || `web-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        expectedVersion: selected.currentVersion,
        changeReason: '关联用例已更新，复制当前执行映射并重新验证', mapping,
      });
      showToast(`已生成候选 v${next.versionNo}，请在 DSH 重新验证资产 #${selected.id}`);
      setSelected(null);
      await refresh();
    } catch (error: any) { showToast(error.message || '生成复验候选失败', 'error'); }
    finally { setBusy(false); }
  };

  const act = async (kind: 'unblock' | 'publish' | 'approve' | 'archive' | 'discard') => {
    if (!selected) return;
    let reason = '';
    if (kind === 'approve' && !window.confirm(`确认审核通过“${selected.caseNo || `资产 #${selected.id}`}”的当前执行映射？通过后可用于日常复跑。`)) return;
    if (kind === 'unblock' && !window.confirm(`确认解除“${selected.caseNo || `资产 #${selected.id}`}”的阻断状态？解除后仍须重新执行验证。`)) return;
    if (kind === 'publish' && !window.confirm(`确认将“${selected.caseNo || `资产 #${selected.id}`}”当前版本发布为冻结的跨项目复用版？`)) return;
    if (kind === 'archive' || kind === 'discard') {
      const answer = window.prompt(kind === 'archive' ? '请输入舍弃整个自动化资产的原因（保留历史和证据）' : '请输入舍弃待验证版本的原因');
      if (answer === null) return;
      reason = answer.trim();
      if (reason.length < 2) { showToast('请填写至少 2 字的舍弃原因', 'error'); return; }
    }
    setBusy(true);
    try {
      if (kind === 'unblock') {
        await unblockAutomationAsset(project, selected.id);
        showToast('已人工解除阻断');
      } else if (kind === 'approve') {
        await approveAutomationVersion(project, selected.id, selected.currentVersion);
        showToast('当前映射已审核通过，可供日常复跑');
      } else if (kind === 'discard' && candidate) {
        await discardAutomationCandidate(project, selected.id, candidate.versionNo, reason);
        showToast('待验证版本已舍弃');
      } else if (kind === 'archive') {
        await archiveAutomationAsset(project, selected.id, reason);
        showToast('自动化资产已舍弃，历史版本和证据保留');
      } else if (kind === 'publish') {
        const publicationId = await publishAutomationAsset(project, selected.id, selected.currentVersion);
        showToast(`已发布冻结版本，复用编号 ${publicationId}`);
      }
      await refresh();
      if (kind === 'publish') {
        setSelected(await getAutomationAsset(project, selected.id));
        setPublications(await listAutomationPublications(project, selected.id));
      } else setSelected(null);
    } catch (error: any) { showToast(error.message || '操作失败', 'error'); }
    finally { setBusy(false); }
  };

  const managePublication = async (kind: 'request' | 'approve' | 'reject' | 'withdraw', publication?: AutomationPublication) => {
    if (!selected) return;
    let reason = '';
    if (kind === 'request' && !window.confirm(`确认将“${selected.caseNo || `资产 #${selected.id}`}”提交系统级审核？`)) return;
    if (kind === 'approve' && !window.confirm(`确认通过“${selected.caseNo || `资产 #${selected.id}`}”的系统级发布申请？通过后所有项目均可检索。`)) return;
    if (kind === 'reject' || kind === 'withdraw') {
      const answer = window.prompt(kind === 'reject' ? '请输入系统级驳回原因' : '请输入撤回原因；已采用的目标项目资产保留来源记录');
      if (answer === null) return;
      reason = answer.trim();
      if (reason.length < 2) { showToast('请填写至少 2 字的原因', 'error'); return; }
    }
    setBusy(true);
    try {
      if (kind === 'request') await requestSystemAutomationPublication(project, selected.id, selected.currentVersion);
      else if (kind === 'approve' || kind === 'reject') await reviewSystemAutomationPublication(project, selected.id, publication!.id, kind === 'approve', reason);
      else await withdrawAutomationPublication(project, selected.id, publication!.id, reason);
      showToast(kind === 'request' ? '已提交系统级审核' : kind === 'approve' ? '系统级发布已生效' : kind === 'reject' ? '系统级申请已驳回' : '发布版已撤回');
      const updated = await getAutomationAsset(project, selected.id);
      setSelected(updated);
      setPublications(await listAutomationPublications(project, selected.id));
      await refresh();
    } catch (error: any) { showToast(error.message || '发布操作失败', 'error'); }
    finally { setBusy(false); }
  };

  const eligible = items.filter(asset => !rowSelectionBlocker(asset, selectionMode, permissions));
  const checkedIds = Object.keys(batchSelection).map(Number);
  const selectedTargets = () => Object.values(batchSelection)
    .map(({ assetId, versionNo }) => ({ assetId, versionNo }));
  const clearBatchSelection = () => setBatchSelection({});
  const toggleCurrentPage = (checked: boolean) => setBatchSelection(previous => {
    const next = { ...previous };
    if (!checked) {
      eligible.forEach(asset => { delete next[asset.id]; });
      return next;
    }
    const remaining = BATCH_LIMIT - Object.keys(next).length;
    eligible.filter(asset => !next[asset.id]).slice(0, Math.max(0, remaining))
      .forEach(asset => { next[asset.id] = batchSelectionOf(asset); });
    return next;
  });
  const toggleAsset = (asset: AutomationAsset, checked: boolean) => setBatchSelection(previous => {
    const next = { ...previous };
    if (checked) next[asset.id] = batchSelectionOf(asset);
    else delete next[asset.id];
    return next;
  });
  const currentPageAllSelected = eligible.length > 0 && eligible.every(asset => Boolean(batchSelection[asset.id]));
  const coveragePageCount = Math.max(1, Math.ceil(coverageTasks.length / AUXILIARY_PAGE_SIZE));
  const rulePageCount = Math.max(1, Math.ceil(pendingRules.length / AUXILIARY_PAGE_SIZE));
  const visibleCoverageTasks = coverageTasks.slice((coveragePage - 1) * AUXILIARY_PAGE_SIZE, coveragePage * AUXILIARY_PAGE_SIZE);
  const visiblePendingRules = pendingRules.slice((rulePage - 1) * AUXILIARY_PAGE_SIZE, rulePage * AUXILIARY_PAGE_SIZE);
  const batchPromote = async () => {
    const targets = selectedTargets();
    if (!targets.length || !window.confirm(`将 ${targets.length} 条个人草稿用例及其已验证映射提交为项目正式资产？提交后项目成员可见。`)) return;
    setBusy(true);
    try {
      await batchPromoteAutomationDrafts(project, targets);
      clearBatchSelection();
      setSelectionMode('PUBLISH');
      showToast(`已提交 ${targets.length} 项到项目正式资产；现在可批量发布复用版`);
      if (selected && targets.some(target => target.assetId === selected.id)) setSelected(await getAutomationAsset(project, selected.id));
      await refresh();
    } catch (error: any) { showToast(error.message || '批量提交失败；未升级任何资产', 'error'); }
    finally { setBusy(false); }
  };
  const batchApprove = async () => {
    const targets = selectedTargets();
    if (!targets.length || !window.confirm(`确认审核通过已选择的 ${targets.length} 项执行映射？通过后可用于日常复跑。`)) return;
    setBusy(true);
    try {
      await batchApproveAutomationVersions(project, targets);
      clearBatchSelection();
      showToast(`已审核通过 ${targets.length} 项自动化资产`);
      await refresh();
    } catch (error: any) { showToast(error.message || '批量审核失败；未提交任何审核结果', 'error'); }
    finally { setBusy(false); }
  };

  const batchPublish = async () => {
    const targets = selectedTargets();
    if (!targets.length || !window.confirm(`确认将 ${targets.length} 项项目正式映射发布为冻结的跨项目复用版？`)) return;
    setBusy(true);
    try {
      const results = await batchPublishAutomationAssets(project, targets);
      clearBatchSelection();
      showToast(`已提交 ${results.length} 项冻结复用版`);
      await refresh();
    } catch (error: any) { showToast(error.message || '批量发布失败；未发布任何资产', 'error'); }
    finally { setBusy(false); }
  };

  const batchRequestSystem = async () => {
    const targets = selectedTargets();
    if (!targets.length || !window.confirm(`确认将 ${targets.length} 项跨项目复用资产提交系统级审核？`)) return;
    setBusy(true);
    try {
      await batchRequestSystemAutomation(project, targets);
      clearBatchSelection();
      showToast(`已提交 ${targets.length} 项系统级审核申请`);
      await refresh();
    } catch (error: any) { showToast(error.message || '批量申请失败；未提交任何资产', 'error'); }
    finally { setBusy(false); }
  };
  const batchApproveSystem = async () => {
    const targets = Object.values(batchSelection).filter(item => item.publicationId)
      .map(item => ({ assetId: item.assetId, publicationId: item.publicationId! }));
    if (!targets.length || !window.confirm(`确认通过 ${targets.length} 项系统级发布申请？通过后所有项目都可以检索这些冻结资产。`)) return;
    setBusy(true);
    try {
      await batchApproveSystemAutomation(project, targets);
      clearBatchSelection();
      showToast(`已审核通过 ${targets.length} 项系统级发布申请`);
      await refresh();
    } catch (error: any) { showToast(error.message || '系统级批量审核失败；未通过任何申请', 'error'); }
    finally { setBusy(false); }
  };

  return <div className="p-4 sm:p-6">
    <div className="mb-5 flex items-start justify-between gap-3">
      <div><h1 className="text-xl font-bold text-gray-900">自动化资产</h1>
        <p className="mt-1 text-sm text-gray-500">升级路径：个人草稿 → 项目正式资产 → 跨项目复用版 → 系统级审核。每一步均支持批量选择，单次最多 100 项；原执行版本、运行与证据保留。</p></div>
      <div className="flex flex-wrap gap-2">
        <select aria-label="资产类型" value={typeFilter} onChange={event => { setTypeFilter(event.target.value as 'ALL' | 'UI' | 'API'); setPage(1); clearBatchSelection(); }} className="rounded-lg border px-3 py-2 text-sm"><option value="ALL">全部类型</option><option value="UI">UI 自动化</option><option value="API">接口自动化</option></select>
        <select aria-label="升级层级" value={scopeFilter} onChange={event => { setScopeFilter(event.target.value as typeof scopeFilter); setPage(1); clearBatchSelection(); }} className="rounded-lg border px-3 py-2 text-sm"><option value="ALL">全部层级</option><option value="PROJECT">仅项目级</option><option value="REUSABLE">已发布复用级</option><option value="PENDING_SYSTEM">系统级待审核</option><option value="SYSTEM">系统级已生效</option></select>
        <select aria-label="批量操作" value={selectionMode} onChange={event => { setSelectionMode(event.target.value as SelectionMode); clearBatchSelection(); }} className="rounded-lg border px-3 py-2 text-sm">
          <option value="PROMOTE">① 草稿提交项目正式资产</option><option value="REVIEW">审核待审映射</option>
          <option value="PUBLISH">② 项目资产发布复用版</option><option value="SYSTEM">③ 复用版申请系统级</option>
          {permissions.canReviewSystem && <option value="SYSTEM_REVIEW">④ 系统级申请批量审核</option>}
        </select>
        {selectionMode === 'PROMOTE' && <button disabled={busy || checkedIds.length === 0} onClick={batchPromote} className="rounded-lg bg-indigo-700 px-3 py-2 text-sm text-white disabled:opacity-50">批量提交项目正式资产（{checkedIds.length}）</button>}
        {selectionMode === 'REVIEW' && <button disabled={busy || checkedIds.length === 0} onClick={batchApprove} className="rounded-lg bg-green-700 px-3 py-2 text-sm text-white disabled:opacity-50">批量审核已选（{checkedIds.length}）</button>}
        {selectionMode === 'PUBLISH' && <button disabled={busy || checkedIds.length === 0} onClick={batchPublish} className="rounded-lg bg-blue-700 px-3 py-2 text-sm text-white disabled:opacity-50">批量发布复用版（{checkedIds.length}）</button>}
        {selectionMode === 'SYSTEM' && <button disabled={busy || checkedIds.length === 0} onClick={batchRequestSystem} className="rounded-lg bg-purple-700 px-3 py-2 text-sm text-white disabled:opacity-50">批量申请系统级审核（{checkedIds.length}）</button>}
        {selectionMode === 'SYSTEM_REVIEW' && <button disabled={busy || checkedIds.length === 0} onClick={batchApproveSystem} className="rounded-lg bg-green-700 px-3 py-2 text-sm text-white disabled:opacity-50">批量通过系统级申请（{checkedIds.length}）</button>}
        <button onClick={refresh} className="rounded-lg border px-3 py-2 text-sm">刷新</button>
      </div>
    </div>
    <section className="mb-5 rounded-xl border border-indigo-200 bg-indigo-50/50 p-4" aria-label="当前批量操作说明">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div><h2 className="font-semibold text-indigo-950">当前批量操作：{selectionGuidance[selectionMode].title}</h2>
          <p className="mt-1 text-sm text-indigo-900">{selectionGuidance[selectionMode].description}</p></div>
        <span className="rounded-full bg-white px-3 py-1 text-sm font-medium text-indigo-800">已跨页选择 {checkedIds.length}/{BATCH_LIMIT} 项</span>
      </div>
      <p className="mt-2 text-xs text-indigo-800">复选框不可选时，具体原因会直接显示在该行；切换批量操作或筛选条件会清空已选内容，翻页不会清空。</p>
    </section>
    <section className="mb-5 rounded-xl border bg-white p-5" aria-label="UI 测试规则覆盖清单">
      <h2 className="font-semibold">UI 测试规则覆盖清单（不是自动化资产）</h2>
      <p className="mt-1 text-sm text-gray-600">这里核对的是“一轮 UI 测试必须检查哪些通用规则和业务场景”，例如必填项、互斥条件和结果断言。下方资产表才是可复跑的执行映射。单条用例通过不等于整轮规则覆盖完成。</p>
      {pendingRules.length > 0 && <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
        <div className="flex items-center justify-between gap-2"><strong>待人工审核的项目规则</strong><span className="text-xs text-amber-800">共 {pendingRules.length} 条 · 第 {rulePage}/{rulePageCount} 页</span></div>
        {visiblePendingRules.map(rule => <div key={rule.id} className="mt-2 flex items-center justify-between gap-3 rounded border border-amber-100 bg-white/70 p-2">
          <span><strong>{rule.title}</strong><span className="ml-2 text-gray-600">{checkKindLabel(rule.checkKind)} · 规则编号 {rule.ruleCode} · 第 {rule.versionNo} 版</span></span>
          <button disabled={busy} onClick={async () => { if (!window.confirm(`确认启用规则“${rule.title}”？启用后新建的 UI 测试任务必须核对这条规则。`)) return; setBusy(true); try { await approveUiExecutionRule(project, rule.id); await refresh(); showToast('规则已审核生效，后续新任务将使用'); }
            catch (error: any) { showToast(error.message || '审核失败', 'error'); } finally { setBusy(false); } }}
            className="rounded bg-amber-700 px-3 py-1 text-white disabled:opacity-50">审核生效</button>
        </div>)}
        {rulePageCount > 1 && <div className="mt-3 flex items-center justify-end gap-2"><button disabled={rulePage <= 1} onClick={() => setRulePage(value => value - 1)} className="rounded border border-amber-300 bg-white px-2 py-1 disabled:opacity-40">上一页</button><button disabled={rulePage >= rulePageCount} onClick={() => setRulePage(value => value + 1)} className="rounded border border-amber-300 bg-white px-2 py-1 disabled:opacity-40">下一页</button></div>}
      </div>}
      {coverageTasks.length === 0 ? <p className="mt-3 text-sm text-gray-500">暂无覆盖任务，可在 DSH 发起 UI 测试时创建。</p>
        : <div className="mt-3 space-y-3"><div className="flex items-center justify-between gap-2 text-xs text-gray-500"><span>共 {coverageTasks.length} 个测试任务 · 第 {coveragePage}/{coveragePageCount} 页</span><span>每页 {AUXILIARY_PAGE_SIZE} 个</span></div>{visibleCoverageTasks.map(task => {
          const confirmationBlockers = coverageConfirmationBlockers(task);
          return <div key={task.taskId} className="rounded-lg border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2"><strong>UI 测试任务 #{task.taskId}</strong>
            <span>{task.result === 'PASS' ? '规则清单已覆盖完成' : task.result === 'INVENTORY_UNCONFIRMED' ? '等待人工确认测试范围' : '仍有规则或场景未覆盖'} · 已覆盖 {task.coveredCount}/{task.requiredCount}</span></div>
          <p className="mt-1 text-gray-500">目标：{task.targetOrigin}</p>
          <ul className="mt-2 space-y-1">{task.rules.map(rule => <li key={rule.ruleCode}>
            <strong>{checkKindLabel(rule.checkKind)}</strong> · {applicabilityLabel(rule.applicability)} · {coverageStatusLabel(rule.status)}
            {rule.reason && <span className="ml-2 text-gray-500">依据：{rule.reason}</span>}
            <span className="ml-2 text-xs text-gray-400">规则 {rule.ruleCode} 第 {rule.ruleVersion} 版</span>
          </li>)}</ul>
          <ul className="mt-2 space-y-1">{task.obligations.map(item => <li key={item.id}>
            <strong>{item.fieldLabel}</strong> · 页面 {item.pagePath} · {applicabilityLabel(item.applicability)} · {coverageStatusLabel(item.status)}
            <span className="ml-2 text-gray-500">来源：{item.sourceBasis}</span>
          </li>)}</ul>
          {task.inventoryStatus === 'UNCONFIRMED' && <>{confirmationBlockers.length > 0 && <div role="status" className="mt-3 rounded bg-amber-50 p-2 text-amber-900">暂时不能确认：{confirmationBlockers.join('；')}。</div>}
            <button disabled={busy || confirmationBlockers.length > 0}
            onClick={async () => { if (!window.confirm(`确认 UI 测试任务 #${task.taskId} 的规则和场景清单？确认后，本轮测试必须逐项给出运行结果。`)) return; setBusy(true); try { await confirmUiCoverageTask(project, task.taskId); await refresh(); showToast('已确认本轮规则与场景清单'); }
              catch (error: any) { showToast(error.message || '确认失败', 'error'); } finally { setBusy(false); } }}
            className="mt-3 rounded bg-blue-700 px-3 py-2 text-white disabled:cursor-not-allowed disabled:opacity-50">人工确认本轮测试范围</button></>}
        </div>})}
        {coveragePageCount > 1 && <div className="flex items-center justify-end gap-2"><button disabled={coveragePage <= 1} onClick={() => setCoveragePage(value => value - 1)} className="rounded border px-2 py-1 disabled:opacity-40">上一页</button><button disabled={coveragePage >= coveragePageCount} onClick={() => setCoveragePage(value => value + 1)} className="rounded border px-2 py-1 disabled:opacity-40">下一页</button></div>}
        </div>}
    </section>
    {loading ? <p className="text-sm text-gray-500">加载中…</p> : items.length === 0
      ? <div className="rounded-xl border bg-white p-8 text-center text-sm text-gray-500">暂无自动化资产。可在 DSH 中对已有用例提出执行映射，跑通后会显示为已验证。</div>
      : <div className="overflow-x-auto rounded-xl border bg-white"><table className="w-full min-w-[1040px] text-left text-sm">
          <thead className="bg-gray-50 text-gray-500"><tr><th className="p-3"><div className="flex items-center gap-2"><input type="checkbox" aria-label={selectionMode === 'PROMOTE' ? '选择本页全部可提交草稿资产' : selectionMode === 'REVIEW' ? '选择本页全部可审核资产' : selectionMode === 'SYSTEM' ? '选择本页全部可申请系统级资产' : selectionMode === 'SYSTEM_REVIEW' ? '选择本页全部待审系统级申请' : '选择本页全部可发布资产'} checked={currentPageAllSelected} onChange={event => toggleCurrentPage(event.target.checked)} /><span className="whitespace-nowrap text-xs">选择</span></div></th><th className="p-3">用例</th><th className="p-3">类型</th><th className="p-3">归属</th><th className="p-3">提交人</th><th className="p-3">执行状态</th><th className="p-3">审核</th><th className="p-3">当前版本</th><th className="p-3">自愈次数</th><th className="p-3">操作</th></tr></thead>
          <tbody>{items.map(asset => {
            const blocker = rowSelectionBlocker(asset, selectionMode, permissions);
            const limitReached = checkedIds.length >= BATCH_LIMIT && !batchSelection[asset.id];
            return <tr key={asset.id} className="border-t align-top">
            <td className="p-3"><div className="flex min-w-[150px] items-start gap-2"><input className="mt-1" type="checkbox" aria-label={`选择资产 ${asset.caseNo || asset.id}`} aria-describedby={blocker || limitReached ? `asset-selection-reason-${asset.id}` : undefined} disabled={Boolean(blocker) || limitReached} checked={Boolean(batchSelection[asset.id])} onChange={event => toggleAsset(asset, event.target.checked)} />
              {(blocker || limitReached) && <span id={`asset-selection-reason-${asset.id}`} className="text-xs leading-5 text-gray-500">{limitReached ? `单次最多选择 ${BATCH_LIMIT} 项` : blocker}</span>}</div></td>
            <td className="p-3 font-medium">{asset.caseNo || `#${asset.caseId}`}</td>
            <td className="p-3">{asset.assetType === 'API' ? '接口' : 'UI'}</td>
            <td className="p-3">{asset.caseKind === 'FORMAL' ? '正式用例' : '个人草稿'}</td>
            <td className="p-3">#{asset.createdBy}</td>
            <td className="p-3"><span className={`rounded px-2 py-1 text-xs ${colors[asset.status] || 'bg-gray-100'}`}>{executionStatusLabel(asset.status)}</span>{asset.caseMissing ? <span className="ml-2 text-xs text-red-700">关联用例已删除</span> : asset.caseStale && <span className="ml-2 text-xs text-red-700">用例已更新</span>}</td>
            <td className="p-3" title={approvalBlocker(asset) || undefined}>{asset.reviewStatus === 'APPROVED' ? '已通过' : asset.reviewStatus === 'REJECTED' ? '已舍弃' : approvalBlocker(asset) ? '待复验' : '待审核'}</td>
            <td className="p-3">v{asset.currentVersion}{asset.latestVersion > asset.currentVersion ? ` · 待验证 v${asset.latestVersion}` : ''}</td>
            <td className="p-3">{asset.healCount}{asset.healCount > 3 ? ' · 高频自愈' : ''}</td>
            <td className="p-3"><button onClick={() => open(asset)} className="text-blue-700 hover:underline">查看详情</button></td>
          </tr>})}</tbody>
        </table></div>}
    <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-gray-600"><span>共 {total} 项 · 第 {page}/{Math.max(1, Math.ceil(total / 50))} 页 · 已跨页选择 {checkedIds.length} 项</span>
      <button disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)} className="rounded border px-3 py-1 disabled:opacity-40">上一页</button>
      <button disabled={loading || page * 50 >= total} onClick={() => setPage(value => value + 1)} className="rounded border px-3 py-1 disabled:opacity-40">下一页</button>
      {checkedIds.length > 0 && <button onClick={clearBatchSelection} className="rounded border px-3 py-1 text-gray-700">清空已选</button>}
    </div>
    {selected && <div className="mt-5 rounded-xl border bg-white p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{selected.caseNo || `原用例 #${selected.caseId}`} · {selected.assetType === 'API' ? '接口' : 'UI'} 映射 v{selected.currentVersion}</h2>
        <div className="flex gap-2">
          {selected.status === 'BLOCKED' && <button disabled={busy} onClick={() => act('unblock')} className="rounded bg-amber-100 px-3 py-2 text-sm text-amber-800 disabled:opacity-50">人工确认解除阻断</button>}
          {(permissions.canManage || selected.caseKind === 'DRAFT') && !approvalBlocker(selected) && selected.reviewStatus === 'PENDING' && <button disabled={busy} onClick={() => act('approve')} className="rounded bg-green-100 px-3 py-2 text-sm text-green-800 disabled:opacity-50">审核通过</button>}
          {selected.caseStale && !selected.caseMissing && selected.status !== 'ARCHIVED' && selected.status !== 'BLOCKED' && candidate?.status !== 'DRAFT' && <button disabled={busy || !version} onClick={revalidateCase} className="rounded bg-amber-100 px-3 py-2 text-sm text-amber-800 disabled:opacity-50">生成复验候选版</button>}
          {permissions.canManage && !publicationBlocker(selected) && <button disabled={busy} onClick={() => act('publish')} className="rounded bg-blue-100 px-3 py-2 text-sm text-blue-800 disabled:opacity-50">发布冻结复用版</button>}
          {candidate?.status === 'DRAFT' && <button disabled={busy} onClick={() => act('discard')} className="rounded border border-amber-300 px-3 py-2 text-sm text-amber-800 disabled:opacity-50">舍弃待验证版</button>}
          {selected.status !== 'ARCHIVED' && <button disabled={busy || !version || candidate?.status === 'DRAFT'} onClick={() => setEditing(value => !value)} className="rounded border px-3 py-2 text-sm disabled:opacity-50">{editing ? '取消修订' : '修订映射'}</button>}
          {permissions.canManage && selected.reusablePublicationId && !selected.systemPublicationId && !selected.systemRequestId && <button disabled={busy} onClick={() => managePublication('request')} className="rounded bg-indigo-100 px-3 py-2 text-sm text-indigo-800 disabled:opacity-50">提交系统级审核</button>}
          {selected.status !== 'ARCHIVED' && <button disabled={busy} onClick={() => act('archive')} className="rounded border border-red-300 px-3 py-2 text-sm text-red-700 disabled:opacity-50">舍弃资产</button>}
          <button onClick={() => setSelected(null)} className="rounded border px-3 py-2 text-sm">关闭</button>
        </div>
      </div>
      <section className="mt-4 rounded-lg border border-indigo-100 bg-indigo-50/40 p-3 text-sm" aria-label="发布与采用">
        <h3 className="font-semibold">发布与采用</h3>
        {publications.length === 0 ? <p className="mt-2 text-gray-600">尚未发布。先真实执行并审核正式用例映射，再发布跨项目复用版。</p> :
          <div className="mt-2 space-y-2">{publications.map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded border bg-white p-2">
            <span>#{item.id} · {item.scope === 'SYSTEM' ? '系统级' : '跨项目复用级'} · v{item.versionNo} · {item.status} · 已采用 {item.adoptionCount} 次
              {item.retirementReason ? ` · ${item.retirementReason}` : ''}</span>
            <span className="flex flex-wrap gap-2">
              {permissions.canReviewSystem && item.scope === 'SYSTEM' && item.status === 'PENDING_REVIEW' && <>
                <button disabled={busy} onClick={() => managePublication('approve', item)} className="rounded border px-2 py-1 text-green-700">审核通过</button>
                <button disabled={busy} onClick={() => managePublication('reject', item)} className="rounded border px-2 py-1 text-red-700">驳回</button>
              </>}
              {item.adoptionCount > 0 && <button disabled={busy} onClick={async () => {
                try {
                  const rows = await listAutomationAdoptions(project, selected.id, item.id);
                  setAdoptions(prev => ({ ...prev, [item.id]: rows }));
                }
                catch (error: any) { showToast(error.message || '读取采用记录失败', 'error'); }
              }} className="rounded border px-2 py-1 text-blue-700">查看采用</button>}
              {item.status === 'ACTIVE' && (item.scope === 'SYSTEM' ? permissions.canReviewSystem : permissions.canManage) && <button disabled={busy} onClick={() => managePublication('withdraw', item)} className="rounded border px-2 py-1 text-red-700">撤回发布</button>}
            </span>
            {adoptions[item.id] && <div className="w-full border-t pt-2 text-xs text-gray-600">{adoptions[item.id].length === 0
              ? '当前账号无权查看目标项目详情。采用次数仍保留。'
              : adoptions[item.id].map(adopted => <div key={adopted.targetAssetId}>
                <Link to={`/projects/${adopted.targetProjectId}/automation-assets?assetId=${adopted.targetAssetId}`} className="text-blue-700 hover:underline">目标项目 #{adopted.targetProjectId} · 资产 #{adopted.targetAssetId}</Link>
                {` · ${adopted.targetStatus} · v${adopted.targetVersion}`}
              </div>)}</div>}
          </div>)}</div>}
      </section>
      {selected.blockedReason && <p className="mt-2 text-sm text-red-700">{selected.blockedReason}</p>}
      {selected.archiveReason && <p className="mt-2 text-sm text-gray-600">舍弃原因：{selected.archiveReason}（操作人 #{selected.archivedBy}）</p>}
      {approvalBlocker(selected) && <p className="mt-2 rounded bg-amber-50 p-3 text-sm text-amber-800">当前不能审核：{approvalBlocker(selected)}。{selected.caseStale && candidate?.status === 'DRAFT' && candidate.revisionKind === 'HEAL'
        ? '这个定位自愈候选不能替代用例改版；请先舍弃候选，再生成复验候选版。'
        : candidate?.status === 'DRAFT' && !selected.caseMissing
          ? `在 DSH 中说“重新验证项目 ${project} 中自动化资产 #${selected.id} 的候选 v${candidate.versionNo}”。` : ''}</p>}
      {selected.caseStale && !selected.caseMissing && <p className="mt-2 text-sm text-amber-700">用例已从 v{selected.sourceCaseVersion} 更新到 v{selected.caseVersion}；复验通过后再审核。</p>}
      {version && <div className="mt-4"><h3 className="mb-2 text-sm font-semibold">执行映射</h3>
        {selected.assetType === 'UI' && navigationInfo(version.mapping) && <p className="mb-2 rounded border border-blue-100 bg-blue-50 p-2 text-sm text-blue-900">导航锚点：{navigationInfo(version.mapping)?.entryPage} → {navigationInfo(version.mapping)?.targetPage} · {navigationInfo(version.mapping)?.steps} 步；到达后再执行本用例功能步骤。</p>}
        {selected.assetType === 'API' && <p className="mb-2 text-xs text-gray-500">密钥以引用保存；执行证据仅含请求摘要、响应哈希和断言结果。</p>}
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded bg-gray-50 p-3 text-xs">{JSON.stringify(version.mapping, null, 2)}</pre></div>}
      {candidate && <div className="mt-4 rounded border border-amber-200 bg-amber-50 p-3 text-sm">候选 v{candidate.versionNo}：{candidate.status === 'DRAFT' ? '待验证' : '已舍弃'}。修订依据：{candidate.changeReason}<pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(candidate.mapping, null, 2)}</pre></div>}
      {editing && <div className="mt-4 space-y-2 rounded-lg border border-blue-100 bg-blue-50 p-4">
        <label className="block text-sm font-medium">修订依据</label>
        <input value={changeReason} onChange={event => setChangeReason(event.target.value)} placeholder="说明业务或页面变化，至少 10 字" className="w-full rounded border p-2 text-sm" />
        <label className="block text-sm font-medium">新执行映射 JSON</label>
        <textarea value={editJson} onChange={event => setEditJson(event.target.value)} rows={14} className="w-full rounded border p-2 font-mono text-xs" />
        <button disabled={busy} onClick={revise} className="rounded bg-blue-700 px-3 py-2 text-sm text-white disabled:opacity-50">保存为待验证版本</button>
      </div>}
      <h3 className="mb-2 mt-5 text-sm font-semibold">最近运行</h3>
      {runs.length === 0 ? <p className="text-sm text-gray-500">暂无运行记录</p> : <div className="space-y-2">{runs.map(run => <div key={run.id} className="rounded border p-3 text-sm">
        <span className="font-medium">#{run.id} · v{run.versionNo} · {run.result}</span>
        <span className="ml-3 text-gray-500">{run.durationMs} ms · {run.evidenceSessionId ? `浏览器证据会话 #${run.evidenceSessionId}` : run.apiEvidenceId ? `接口证据 #${run.apiEvidenceId}` : '结果已记录；原始证据与 PDF 仅在执行者本机'}</span>
        {run.apiEvidenceId && <button onClick={() => showApiEvidence(selected.id, run.apiEvidenceId!)} className="ml-3 text-blue-700 hover:underline">查看接口证据</button>}
        {!!run.logEvidence?.length && <details className="mt-2"><summary>日志断言：{run.logEvidence.filter(item => item.result === 'PASS').length}/{run.logEvidence.length} 通过</summary>
          {run.logEvidence.map(item => <div key={item.ruleId} className="mt-1 text-sm"><strong>{item.ruleId}</strong> · {item.serviceName || '服务未确认'} · {item.result}
            <span className="ml-2">{item.purpose === 'REQUEST_ASSOCIATION' ? '请求关联证据' : '业务事件证据'}</span>
            <pre className="overflow-auto whitespace-pre-wrap">{JSON.stringify(item, null, 2)}</pre></div>)}
        </details>}
        {run.failureReason && <p className="mt-1 text-red-700">{run.failureReason}</p>}
      </div>)}</div>}
      {apiEvidence && <div className="mt-4 rounded-lg border bg-gray-50 p-3 text-sm"><div className="flex justify-between"><strong>接口证据 #{apiEvidence.id} · {apiEvidence.result}</strong><button onClick={() => setApiEvidence(null)}>关闭</button></div><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(apiEvidence.evidence, null, 2)}</pre></div>}
    </div>}
  </div>;
}
