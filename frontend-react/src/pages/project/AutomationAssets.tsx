import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import {
  approveAutomationVersion, batchApproveAutomationVersions, batchApproveSystemAutomation,
  batchPromoteAutomationDrafts, batchPublishAutomationAssets, preflightPromoteAutomationDrafts,
  batchRequestSystemAutomation, archiveAutomationAsset, discardAutomationCandidate,
  getAutomationApiEvidence, getAutomationVersion, getAutomationAsset, getAutomationPermissions, listAutomationAssetsPage,
  listAutomationPublications, listAutomationAdoptions, requestSystemAutomationPublication, reviewSystemAutomationPublication,
  withdrawAutomationPublication, listAutomationRuns,
  proposeAutomationVersion, publishAutomationAsset, unblockAutomationAsset,
  type AutomationApiEvidence, type AutomationAsset, type AutomationRun, type AutomationVersion,
  type AutomationPublication, type AutomationAdoption,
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

function MappingContractOverview({ mapping }: { mapping: Record<string, unknown> }) {
  const outcomes = Array.isArray(mapping.expectedOutcomes) ? mapping.expectedOutcomes as Array<Record<string, unknown>> : [];
  const refs = Array.isArray(mapping.knowledgeRefs) ? mapping.knowledgeRefs as Array<Record<string, unknown>> : [];
  const runtime = mapping.runtimeData && typeof mapping.runtimeData === 'object' && !Array.isArray(mapping.runtimeData)
    ? Object.entries(mapping.runtimeData as Record<string, Record<string, unknown>>) : [];
  const assertions = Array.isArray(mapping.assertions) ? mapping.assertions as Array<Record<string, unknown>> : [];
  const linked = (id: unknown) => assertions.filter(item => item.expectedRef === id).length;
  return <div className="mb-3 grid gap-3 lg:grid-cols-3" aria-label="执行映射业务摘要">
    <section className="rounded-lg border bg-white p-3"><h4 className="font-medium">数据契约</h4>
      <p className="mt-1 text-xs text-gray-500">回归层级：{String(mapping.regressionTier || 'REGRESSION（默认）')}</p>
      {runtime.length ? <ul className="mt-2 space-y-1 text-sm">{runtime.map(([name, rule]) => <li key={name}>
        <strong>{name}</strong>{rule.required ? '（必填）' : '（可选）'}{rule.description ? `：${String(rule.description)}` : ''}
      </li>)}</ul> : <p className="mt-2 text-sm text-amber-700">未声明运行数据契约；环境切换前需要补齐。</p>}
    </section>
    <section className="rounded-lg border bg-white p-3"><h4 className="font-medium">预期与主断言</h4>
      {outcomes.length ? <ul className="mt-2 space-y-1 text-sm">{outcomes.map(item => <li key={String(item.id)}>
        <strong>{String(item.id)}</strong> · {String(item.title || '未命名预期')} · {item.automation === 'MANUAL' ? '人工核验' : item.automation === 'NOT_APPLICABLE' ? '不适用' : `主断言 ${linked(item.id)} 条`}
      </li>)}</ul> : <p className="mt-2 text-sm text-amber-700">未拆分编号预期；报告只能显示聚合结论。</p>}
    </section>
    <section className="rounded-lg border bg-white p-3"><h4 className="font-medium">知识来源</h4>
      {refs.length ? <ul className="mt-2 space-y-1 text-sm">{refs.map((item, index) => <li key={`${String(item.type)}-${String(item.id)}-${index}`}>
        {String(item.type)} #{String(item.id)}{item.role ? ` · ${String(item.role)}` : ''}
      </li>)}</ul> : <p className="mt-2 text-sm text-amber-700">未关联用例/TOM/Wiki 来源，变更影响无法追溯。</p>}
    </section>
  </div>;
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

function assetCaseName(asset: AutomationAsset) {
  return asset.caseTitle?.trim() || asset.caseNo || `原用例 #${asset.caseId}`;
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
  const [detailHost, setDetailHost] = useState<HTMLTableCellElement | null>(null);
  const [fallbackDetailHost, setFallbackDetailHost] = useState<HTMLDivElement | null>(null);
  const [version, setVersion] = useState<AutomationVersion | null>(null);
  const [candidate, setCandidate] = useState<AutomationVersion | null>(null);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [apiEvidence, setApiEvidence] = useState<AutomationApiEvidence | null>(null);
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'UI' | 'API'>('ALL');
  const [scopeFilter, setScopeFilter] = useState<'ALL' | 'PROJECT' | 'REUSABLE' | 'SYSTEM' | 'PENDING_SYSTEM'>('ALL');
  const [reviewFilter, setReviewFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED'>('ALL');
  const [executionFilter, setExecutionFilter] = useState<'ALL' | 'VERIFIED' | 'DRAFT' | 'DEGRADED' | 'BLOCKED' | 'ARCHIVED'>('ALL');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editJson, setEditJson] = useState('');
  const [changeReason, setChangeReason] = useState('');
  const [batchSelection, setBatchSelection] = useState<Record<number, BatchSelection>>({});
  const [selectionMode, setSelectionMode] = useState<SelectionMode>('PROMOTE');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [result, allowed] = await Promise.all([listAutomationAssetsPage(project, page, 50, scopeFilter, typeFilter,
        reviewFilter, executionFilter, query),
        getAutomationPermissions(project)]);
      setPermissions(allowed);
      setItems(result.items);
      setTotal(result.total);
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
  }, [project, page, scopeFilter, typeFilter, reviewFilter, executionFilter, query, showToast, selectionMode]);

  useEffect(() => { refresh(); }, [refresh]);
  const detailHostRef = useCallback((node: HTMLTableCellElement | null) => setDetailHost(node), []);
  const fallbackDetailHostRef = useCallback((node: HTMLDivElement | null) => setFallbackDetailHost(node), []);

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
  const selectAllMatching = async () => {
    setBusy(true);
    try {
      const next: Record<number, BatchSelection> = {};
      let scanPage = 1;
      let available = 0;
      do {
        const result = await listAutomationAssetsPage(project, scanPage, 100, scopeFilter, typeFilter,
          reviewFilter, executionFilter, query);
        result.items.forEach(asset => {
          if (Object.keys(next).length < BATCH_LIMIT && !rowSelectionBlocker(asset, selectionMode, permissions)) {
            next[asset.id] = batchSelectionOf(asset);
          }
        });
        available = result.total;
        scanPage += 1;
      } while (Object.keys(next).length < BATCH_LIMIT && (scanPage - 1) * 100 < available);
      setBatchSelection(next);
      showToast(Object.keys(next).length ? `已选择全部 ${Object.keys(next).length} 项符合条件的资产` : '当前筛选下没有可执行此操作的资产', Object.keys(next).length ? 'success' : 'info');
    } catch (error: any) { showToast(error.message || '批量选择失败', 'error'); }
    finally { setBusy(false); }
  };
  const batchPromote = async () => {
    const targets = selectedTargets();
    if (!targets.length) return;
    setBusy(true);
    try {
      const checks = await preflightPromoteAutomationDrafts(project, targets);
      const allowedIds = new Set(checks.filter(item => item.eligible).map(item => item.assetId));
      const allowed = targets.filter(item => allowedIds.has(item.assetId));
      const blocked = checks.filter(item => !item.eligible);
      if (blocked.length) {
        setBatchSelection(previous => Object.fromEntries(Object.entries(previous)
          .filter(([assetId]) => allowedIds.has(Number(assetId)))));
        const details = blocked.slice(0, 3).map(item => `${item.caseNo || `资产 #${item.assetId}`}：${item.reason || '不符合提交条件'}`).join('；');
        showToast(`已排除 ${blocked.length} 项不可提交资产。${details}${blocked.length > 3 ? '；请刷新后查看其余原因' : ''}`, 'error');
      }
      if (!allowed.length) return;
      const prompt = blocked.length
        ? `已选 ${targets.length} 项中 ${allowed.length} 项通过提交前检查，${blocked.length} 项已排除。继续将可提交项升级为项目正式资产？`
        : `将 ${allowed.length} 条个人草稿用例及其已验证映射提交为项目正式资产？提交后项目成员可见。`;
      if (!window.confirm(prompt)) return;
      await batchPromoteAutomationDrafts(project, allowed);
      clearBatchSelection();
      setSelectionMode('PUBLISH');
      showToast(`已提交 ${allowed.length} 项到项目正式资产；现在可批量发布复用版`);
      if (selected && allowed.some(target => target.assetId === selected.id)) setSelected(await getAutomationAsset(project, selected.id));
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
        <select aria-label="审核状态" value={reviewFilter} onChange={event => { setReviewFilter(event.target.value as typeof reviewFilter); setPage(1); clearBatchSelection(); }} className="rounded-lg border px-3 py-2 text-sm"><option value="ALL">全部审核状态</option><option value="PENDING">待审核</option><option value="APPROVED">已通过</option><option value="REJECTED">已舍弃</option></select>
        <select aria-label="执行状态" value={executionFilter} onChange={event => { setExecutionFilter(event.target.value as typeof executionFilter); setPage(1); clearBatchSelection(); }} className="rounded-lg border px-3 py-2 text-sm"><option value="ALL">全部执行状态</option><option value="VERIFIED">已验证</option><option value="DRAFT">待验证</option><option value="DEGRADED">需要修复</option><option value="BLOCKED">已阻断</option><option value="ARCHIVED">已舍弃</option></select>
        <input aria-label="检索资产" value={query} onChange={event => { setQuery(event.target.value); setPage(1); clearBatchSelection(); }} placeholder="用例编号、标题或资产 ID" className="min-w-[190px] rounded-lg border px-3 py-2 text-sm" />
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
        <button disabled={busy || loading} onClick={selectAllMatching} className="rounded-lg border px-3 py-2 text-sm disabled:opacity-50">选择全部符合项</button>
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
    {loading ? <p className="text-sm text-gray-500">加载中…</p> : items.length === 0
      ? <div className="rounded-xl border bg-white p-8 text-center text-sm text-gray-500">暂无自动化资产。可在 DSH 中对已有用例提出执行映射，跑通后会显示为已验证。</div>
      : <div className="overflow-x-auto rounded-xl border bg-white"><table className="w-full min-w-[1040px] text-left text-sm">
          <thead className="bg-gray-50 text-gray-500"><tr><th className="p-3"><div className="flex items-center gap-2"><input type="checkbox" aria-label={selectionMode === 'PROMOTE' ? '选择本页全部可提交草稿资产' : selectionMode === 'REVIEW' ? '选择本页全部可审核资产' : selectionMode === 'SYSTEM' ? '选择本页全部可申请系统级资产' : selectionMode === 'SYSTEM_REVIEW' ? '选择本页全部待审系统级申请' : '选择本页全部可发布资产'} checked={currentPageAllSelected} onChange={event => toggleCurrentPage(event.target.checked)} /><span className="whitespace-nowrap text-xs">选择</span></div></th><th className="p-3">用例名称</th><th className="p-3">类型</th><th className="p-3">归属</th><th className="p-3">提交人</th><th className="p-3">执行状态</th><th className="p-3">审核</th><th className="p-3">当前版本</th><th className="p-3">自愈次数</th><th className="p-3">操作</th></tr></thead>
          <tbody>{items.map(asset => {
            const blocker = rowSelectionBlocker(asset, selectionMode, permissions);
            const limitReached = checkedIds.length >= BATCH_LIMIT && !batchSelection[asset.id];
            return <Fragment key={asset.id}><tr className="border-t align-top">
            <td className="p-3"><div className="flex min-w-[150px] items-start gap-2"><input className="mt-1" type="checkbox" aria-label={`选择资产 ${asset.caseNo || asset.id}`} aria-describedby={blocker || limitReached ? `asset-selection-reason-${asset.id}` : undefined} disabled={Boolean(blocker) || limitReached} checked={Boolean(batchSelection[asset.id])} onChange={event => toggleAsset(asset, event.target.checked)} />
              {(blocker || limitReached) && <span id={`asset-selection-reason-${asset.id}`} className="text-xs leading-5 text-gray-500">{limitReached ? `单次最多选择 ${BATCH_LIMIT} 项` : blocker}</span>}</div></td>
            <td className="p-3 font-medium" title={asset.caseNo || undefined}>{assetCaseName(asset)}</td>
            <td className="p-3">{asset.assetType === 'API' ? '接口' : 'UI'}</td>
            <td className="p-3">{asset.caseKind === 'FORMAL' ? '正式用例' : '个人草稿'}</td>
            <td className="p-3">#{asset.createdBy}</td>
            <td className="p-3"><span className={`rounded px-2 py-1 text-xs ${colors[asset.status] || 'bg-gray-100'}`}>{executionStatusLabel(asset.status)}</span>{asset.caseMissing ? <span className="ml-2 text-xs text-red-700">关联用例已删除</span> : asset.caseStale && <span className="ml-2 text-xs text-red-700">用例已更新</span>}</td>
            <td className="p-3" title={approvalBlocker(asset) || undefined}>{asset.reviewStatus === 'APPROVED' ? '已通过' : asset.reviewStatus === 'REJECTED' ? '已舍弃' : approvalBlocker(asset) ? '待复验' : '待审核'}</td>
            <td className="p-3">v{asset.currentVersion}{asset.latestVersion > asset.currentVersion ? ` · 待验证 v${asset.latestVersion}` : ''}</td>
            <td className="p-3">{asset.healCount}{asset.healCount > 3 ? ' · 高频自愈' : ''}</td>
            <td className="p-3"><button onClick={() => open(asset)} className="text-blue-700 hover:underline">查看详情</button></td>
          </tr>{selected?.id === asset.id && <tr><td ref={detailHostRef} colSpan={10} className="border-t bg-slate-50 p-0" /></tr>}</Fragment>})}</tbody>
        </table></div>}
    <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-gray-600"><span>共 {total} 项 · 第 {page}/{Math.max(1, Math.ceil(total / 50))} 页 · 已跨页选择 {checkedIds.length} 项</span>
      <button disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)} className="rounded border px-3 py-1 disabled:opacity-40">上一页</button>
      <button disabled={loading || page * 50 >= total} onClick={() => setPage(value => value + 1)} className="rounded border px-3 py-1 disabled:opacity-40">下一页</button>
      {checkedIds.length > 0 && <button onClick={clearBatchSelection} className="rounded border px-3 py-1 text-gray-700">清空已选</button>}
    </div>
    <div ref={fallbackDetailHostRef} />
    {selected && (items.some(item => item.id === selected.id) ? detailHost : fallbackDetailHost) && createPortal(<div className="p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{assetCaseName(selected)} · {selected.assetType === 'API' ? '接口' : 'UI'} 映射 v{selected.currentVersion}</h2>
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
        <MappingContractOverview mapping={version.mapping} />
        {selected.assetType === 'UI' && navigationInfo(version.mapping) && <p className="mb-2 rounded border border-blue-100 bg-blue-50 p-2 text-sm text-blue-900">导航锚点：{navigationInfo(version.mapping)?.entryPage} → {navigationInfo(version.mapping)?.targetPage} · {navigationInfo(version.mapping)?.steps} 步；到达后再执行本用例功能步骤。</p>}
        {selected.assetType === 'API' && <p className="mb-2 text-xs text-gray-500">密钥以引用保存；执行证据仅含请求摘要、响应哈希和断言结果。</p>}
        <details><summary className="cursor-pointer text-sm text-blue-700">查看技术映射 JSON</summary>
          <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-all rounded bg-gray-50 p-3 text-xs">{JSON.stringify(version.mapping, null, 2)}</pre></details></div>}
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
    </div>, items.some(item => item.id === selected.id) ? detailHost! : fallbackDetailHost!)}
  </div>;
}
