import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext';
import {
  approveUiExecutionRule, confirmUiCoverageTask, decideUiCoverageTaskRule, getUiCoverageTask,
  listPendingUiExecutionRules, listUiCoverageTasks,
  type UiCoverageVerdict, type UiExecutionRule,
} from '../../services/api';

const PAGE_SIZE = 10;

function checkKindLabel(kind: string) {
  return ({ FIELD_PAIR: '字段正反例检查', RUN_ASSERTION: '运行结果断言' } as Record<string, string>)[kind] || '通用 UI 检查';
}
function applicabilityLabel(value: string) {
  return ({ UNKNOWN: '待判断', APPLICABLE: '适用', NOT_APPLICABLE: '不适用' } as Record<string, string>)[value] || value;
}

function statusLabel(value: string) {
  return ({ COVERED: '已覆盖', PENDING: '待执行', UNKNOWN: '待判断', NOT_APPLICABLE: '不适用' } as Record<string, string>)[value] || value;
}

function confirmationBlockers(task: UiCoverageVerdict) {
  const messages: string[] = [];
  const unknownRules = task.rules.filter(rule => rule.applicability === 'UNKNOWN');
  const missing = task.rules.filter(rule => rule.applicability === 'APPLICABLE'
    && !task.obligations.some(item => item.ruleCode === rule.ruleCode));
  const unknownItems = task.obligations.filter(item => item.applicability === 'UNKNOWN');
  if (unknownRules.length) messages.push(`${unknownRules.length} 条规则待判断`);
  if (missing.length) messages.push(`${missing.length} 条适用规则缺少测试场景`);
  if (unknownItems.length) messages.push(`${unknownItems.length} 个场景待判断`);
  return messages;
}

export default function UiCoverageTasks() {
  const project = Number(useParams<{ projectId: string }>().projectId);
  const { showToast } = useApp();
  const [tasks, setTasks] = useState<UiCoverageVerdict[]>([]);
  const [taskPage, setTaskPage] = useState(1);
  const [taskTotal, setTaskTotal] = useState(0);
  const [rules, setRules] = useState<UiExecutionRule[]>([]);
  const [rulePage, setRulePage] = useState(1);
  const [ruleTotal, setRuleTotal] = useState(0);
  const [selected, setSelected] = useState<UiCoverageVerdict | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadTasks = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listUiCoverageTasks(project, taskPage, PAGE_SIZE);
      setTasks(result.items); setTaskTotal(result.total);
      if (result.items.length === 0 && result.total > 0 && taskPage > 1) setTaskPage(value => value - 1);
    } catch (error: any) { showToast(error.message || '加载 UI 规则任务失败', 'error'); }
    finally { setLoading(false); }
  }, [project, taskPage, showToast]);

  const loadRules = useCallback(async () => {
    try {
      const result = await listPendingUiExecutionRules(project, rulePage, PAGE_SIZE);
      setRules(result.items); setRuleTotal(result.total);
      if (result.items.length === 0 && result.total > 0 && rulePage > 1) setRulePage(value => value - 1);
    } catch { setRules([]); setRuleTotal(0); }
  }, [project, rulePage]);

  useEffect(() => { void loadTasks(); }, [loadTasks]);
  useEffect(() => { void loadRules(); }, [loadRules]);

  const decide = async (ruleCode: string, applicability: 'APPLICABLE' | 'NOT_APPLICABLE') => {
    if (!selected) return;
    const reason = window.prompt(applicability === 'APPLICABLE'
      ? '请说明这条规则为什么适用于本轮测试' : '请说明这条规则为什么不适用');
    if (reason === null) return;
    if (reason.trim().length < 2) { showToast('请填写至少 2 字的判断依据', 'error'); return; }
    setBusy(true);
    try {
      const updated = await decideUiCoverageTaskRule(project, selected.taskId, ruleCode, applicability, reason.trim());
      setSelected(updated); await loadTasks(); showToast('规则适用性已更新');
    } catch (error: any) { showToast(error.message || '更新规则适用性失败', 'error'); }
    finally { setBusy(false); }
  };

  const confirm = async () => {
    if (!selected || !window.confirm(`确认 UI 测试任务 #${selected.taskId} 的规则和场景范围？确认后本轮必须逐项给出运行结果。`)) return;
    setBusy(true);
    try {
      const updated = await confirmUiCoverageTask(project, selected.taskId);
      setSelected(updated); await loadTasks(); showToast('本轮测试范围已确认');
    } catch (error: any) { showToast(error.message || '确认失败', 'error'); }
    finally { setBusy(false); }
  };

  const taskPages = Math.max(1, Math.ceil(taskTotal / PAGE_SIZE));
  const rulePages = Math.max(1, Math.ceil(ruleTotal / PAGE_SIZE));
  const blockers = selected ? confirmationBlockers(selected) : [];

  return <div className="p-4 sm:p-6">
    <div className="mb-5"><h1 className="text-xl font-bold text-gray-900">UI 规则任务</h1>
      <p className="mt-1 text-sm text-gray-500">审核每轮 UI 测试需要覆盖的规则和场景；执行映射仍在“自动化资产”维护。</p></div>

    {ruleTotal > 0 && <section className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
      <div className="flex items-center justify-between"><h2 className="font-semibold">待审核项目规则</h2><span className="text-xs">{ruleTotal} 条</span></div>
      <div className="mt-2 divide-y divide-amber-200">{rules.map(rule => <div key={rule.id} className="flex items-center justify-between gap-3 py-2 text-sm">
        <span><strong>{rule.title}</strong><span className="ml-2 text-gray-600">{checkKindLabel(rule.checkKind)}</span></span>
        <button disabled={busy} onClick={async () => { if (!window.confirm(`确认启用规则“${rule.title}”？`)) return; setBusy(true); try { await approveUiExecutionRule(project, rule.id); await loadRules(); showToast('规则已生效'); } catch (error: any) { showToast(error.message || '审核失败', 'error'); } finally { setBusy(false); } }} className="rounded bg-amber-700 px-3 py-1 text-white disabled:opacity-50">审核生效</button>
      </div>)}</div>
      {rulePages > 1 && <Pager page={rulePage} pages={rulePages} onPage={setRulePage} />}
    </section>}

    <section className="rounded-xl border bg-white">
      <div className="grid grid-cols-[90px_1fr_160px_120px_90px] gap-3 border-b bg-gray-50 p-3 text-xs font-medium text-gray-500"><span>任务</span><span>目标</span><span>状态</span><span>覆盖</span><span>操作</span></div>
      {loading ? <p className="p-6 text-sm text-gray-500">加载中…</p> : tasks.length === 0 ? <p className="p-6 text-sm text-gray-500">暂无 UI 规则任务。</p>
        : tasks.map(task => <div key={task.taskId} className="grid grid-cols-[90px_1fr_160px_120px_90px] items-center gap-3 border-b p-3 text-sm last:border-b-0">
          <strong>#{task.taskId}</strong><span className="truncate" title={task.targetOrigin}>{task.targetOrigin}</span>
          <span>{task.result === 'PASS' ? '已完成' : task.inventoryStatus === 'UNCONFIRMED' ? '待确认范围' : '执行中'}</span>
          <span>{task.coveredCount}/{task.requiredCount}</span>
          <button onClick={async () => { try { setSelected(await getUiCoverageTask(project, task.taskId)); } catch (error: any) { showToast(error.message || '加载任务失败', 'error'); } }} className="rounded border px-3 py-1 text-blue-700">处理</button>
        </div>)}
    </section>
    {taskPages > 1 && <Pager page={taskPage} pages={taskPages} onPage={setTaskPage} />}

    {selected && <div className="fixed inset-0 z-50 flex justify-end bg-black/20" role="dialog" aria-modal="true" aria-label={`UI 测试任务 ${selected.taskId}`} onMouseDown={event => { if (event.target === event.currentTarget) setSelected(null); }}>
      <aside className="h-full w-full max-w-2xl overflow-y-auto bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3"><div><h2 className="text-lg font-bold">UI 测试任务 #{selected.taskId}</h2><p className="mt-1 text-sm text-gray-500">{selected.targetOrigin}</p></div><button onClick={() => setSelected(null)} className="rounded border px-3 py-1">关闭</button></div>
        <div className="mt-4 space-y-3">{selected.rules.map(rule => <div key={rule.ruleCode} className="rounded-lg border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><div><strong>{checkKindLabel(rule.checkKind)}</strong><span className="ml-2 text-sm text-gray-500">{rule.ruleCode}</span></div><span className="text-sm">{applicabilityLabel(rule.applicability)} · {statusLabel(rule.status)}</span></div>
          {rule.reason && <p className="mt-1 text-sm text-gray-600">依据：{rule.reason}</p>}
          {selected.inventoryStatus === 'UNCONFIRMED' && <div className="mt-2 flex gap-2"><button disabled={busy} onClick={() => decide(rule.ruleCode, 'APPLICABLE')} className="rounded bg-blue-50 px-3 py-1 text-sm text-blue-700">设为适用</button><button disabled={busy} onClick={() => decide(rule.ruleCode, 'NOT_APPLICABLE')} className="rounded bg-gray-100 px-3 py-1 text-sm text-gray-700">设为不适用</button></div>}
        </div>)}</div>
        <details className="mt-4 rounded-lg border bg-gray-50 p-3"><summary className="cursor-pointer font-medium">测试场景（{selected.obligations.length}）</summary><div className="mt-2 space-y-2">{selected.obligations.length === 0 ? <p className="text-sm text-gray-500">尚无测试场景；适用规则需要由 DSH 补充场景后才能确认。</p> : selected.obligations.map(item => <div key={item.id} className="rounded border bg-white p-2 text-sm"><strong>{item.fieldLabel}</strong><span className="ml-2 text-gray-500">{item.pagePath} · {statusLabel(item.status)}</span><p className="mt-1 text-xs text-gray-500">来源：{item.sourceBasis}</p></div>)}</div></details>
        {selected.inventoryStatus === 'UNCONFIRMED' && <div className="mt-5 border-t pt-4">{blockers.length > 0 && <p className="mb-3 rounded bg-amber-50 p-2 text-sm text-amber-900">暂时不能确认：{blockers.join('；')}。</p>}<button disabled={busy || blockers.length > 0} onClick={confirm} className="rounded bg-blue-700 px-4 py-2 text-white disabled:cursor-not-allowed disabled:opacity-50">确认本轮测试范围</button></div>}
      </aside>
    </div>}
  </div>;
}

function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  return <div className="mt-3 flex items-center justify-end gap-2 text-sm"><span className="text-gray-500">第 {page}/{pages} 页</span><button disabled={page <= 1} onClick={() => onPage(page - 1)} className="rounded border px-3 py-1 disabled:opacity-40">上一页</button><button disabled={page >= pages} onClick={() => onPage(page + 1)} className="rounded border px-3 py-1 disabled:opacity-40">下一页</button></div>;
}

