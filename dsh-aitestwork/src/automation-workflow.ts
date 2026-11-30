import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises'
import { callApi, projectPath, type Binding } from './client.js'

type Kind = 'UI' | 'API'
type NodeName = 'RECALL' | 'RULE_SNAPSHOT' | 'BRANCH' | 'EXECUTE' | 'EVIDENCE' | 'REPORT' | 'VERDICT'
type Node = { name: NodeName; status: 'PENDING' | 'RUNNING' | 'PASS' | 'BLOCKED' | 'FAILED';
  output?: Record<string, unknown>; error?: string; updatedAt?: string }
type Candidate = { scope: string; assetId: number; publicationId?: number; versionNo?: number; matchScore: number }
type Coverage = { taskId: number; result: string; inventoryStatus: string; rules: unknown[]; obligations: unknown[] }
export type Execution = { status?: string; result?: string; reportPath?: string; reportError?: string;
  run?: unknown; sessionId?: number; evidenceId?: number; [key: string]: unknown }
const runId = (run: unknown) => run && typeof run === 'object' && 'id' in run &&
  Number.isSafeInteger(run.id) ? Number(run.id) : undefined
export type Workflow = { id: string; principal: string; projectId: number; assetId: number; kind: Kind;
  targetOrigin: string; scenario: string; branch?: 'REUSE' | 'FRESH'; coverageTaskId?: number;
  result: 'RUNNING' | 'BLOCKED' | 'INCOMPLETE' | 'PASS' | 'FAIL';
  nodes: Node[]; execution?: Execution; createdAt: string; updatedAt: string }
export type Suite = { id: string; principal: string; projectId: number; createdAt: string; updatedAt: string;
  result: 'RUNNING' | 'INCOMPLETE' | 'PASS' | 'FAIL' | 'BLOCKED';
  items: { assetId: number; kind: Kind; targetOrigin: string; workflowId?: string; status: string;
    error?: string; reportPath?: string }[] }
const NODES: NodeName[] = ['RECALL', 'RULE_SNAPSHOT', 'BRANCH', 'EXECUTE', 'EVIDENCE', 'REPORT', 'VERDICT']

/** Persist each transition before continuing. This is a task ledger, not an alternative Hub asset database. */
export class AutomationWorkflowStore {
  constructor(private readonly root = join(homedir(), '.dsh', 'aitestwork-workflows')) {}

  private file(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('自动化任务 ID 无效')
    return join(this.root, `${id}.json`)
  }

  async get(id: string, principal: string): Promise<Workflow> {
    const task = JSON.parse(await readFile(this.file(id), 'utf8')) as Workflow
    if (task.principal !== principal) throw new Error('自动化任务与当前 Hub 连接不匹配')
    return task
  }

  private async save(task: Workflow) {
    task.updatedAt = new Date().toISOString()
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const temp = join(this.root, `.${task.id}.${randomUUID()}.tmp`)
    await writeFile(temp, JSON.stringify(task, null, 2), { flag: 'wx', mode: 0o600 })
    await rename(temp, this.file(task.id))
  }

  private async node(task: Workflow, name: NodeName, status: Node['status'],
    output?: Record<string, unknown>, error?: string) {
    const node = task.nodes.find(item => item.name === name)!
    node.status = status
    node.output = output
    node.error = error
    node.updatedAt = new Date().toISOString()
    await this.save(task)
  }

  async start(binding: Binding, input: { projectId: number; assetId: number; kind: Kind;
    targetUrl: string; scenario: string }): Promise<Workflow> {
    if (!Number.isSafeInteger(input.projectId) || input.projectId < 1 || !Number.isSafeInteger(input.assetId)
        || input.assetId < 1 || !['UI', 'API'].includes(input.kind)
        || !input.scenario?.trim() || input.scenario.length > 500) throw new Error('自动化任务参数无效')
    const target = new URL(input.targetUrl)
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password)
      throw new Error('被测目标地址无效')
    const now = new Date().toISOString()
    const task: Workflow = { id: randomUUID(), principal: JSON.stringify([binding.serverUrl, binding.userId, binding.connectionId]),
      projectId: input.projectId, assetId: input.assetId, kind: input.kind, targetOrigin: target.origin,
      scenario: input.scenario.trim(), result: 'RUNNING', createdAt: now, updatedAt: now,
      nodes: NODES.map(name => ({ name, status: 'PENDING' })) }
    await this.save(task)
    try {
      await this.node(task, 'RECALL', 'RUNNING')
      const candidates: Candidate[] = []
      for (let offset = 0; offset <= 950; offset += 50) {
        const params = new URLSearchParams({ projectId: String(task.projectId), query: task.scenario,
          assetType: task.kind, offset: String(offset), limit: '50' })
        const page = await callApi<Candidate[]>(binding, `/api/aitestwork/dsh/tools/automation-publications/candidates?${params}`)
        candidates.push(...page)
        if (page.length < 50) break
        if (offset === 950) throw new Error('复用候选超过 1000 条，检索范围不完整；请缩小场景')
      }
      await this.node(task, 'RECALL', 'PASS', { candidateCount: candidates.length, candidates })
      await this.node(task, 'RULE_SNAPSHOT', 'RUNNING')
      if (task.kind === 'UI') {
        const coverage = await callApi<Coverage>(binding, `${projectPath(task.projectId)}/ui-coverage`, 'POST',
          { taskKey: `auto-${task.id}`, targetOrigin: task.targetOrigin })
        task.coverageTaskId = coverage.taskId
        await this.node(task, 'RULE_SNAPSHOT', 'PASS', { taskId: coverage.taskId,
          inventoryStatus: coverage.inventoryStatus, rules: coverage.rules })
      } else await this.node(task, 'RULE_SNAPSHOT', 'PASS', { rules: [], basis: 'API mapping assertions' })
      await this.node(task, 'BRANCH', 'RUNNING')
      const related = candidates.filter(item => item.matchScore >= 6)
      const same = related.find(item => item.scope === 'PROJECT' && item.assetId === task.assetId)
      // Creation/adoption is already gated by the Hub service. A new derived target asset
      // must still be executable even while its source remains the matched candidate.
      task.branch = related.length ? 'REUSE' : 'FRESH'
      await this.node(task, 'BRANCH', 'PASS', { branch: task.branch,
        sourceAssetId: same?.assetId ?? related[0]?.assetId, targetAssetId: task.assetId,
        relatedCount: related.length })
      return task
    } catch (error) {
      task.result = 'BLOCKED'
      const active = task.nodes.find(item => item.status === 'RUNNING')
      if (active) await this.node(task, active.name, 'FAILED', undefined,
        error instanceof Error ? error.message : String(error))
      else await this.save(task)
      return task
    }
  }

  async execute(task: Workflow, run: () => Promise<Execution>, binding: Binding): Promise<Workflow> {
    if (task.result !== 'RUNNING' || task.nodes.find(item => item.name === 'BRANCH')?.status !== 'PASS')
      throw new Error('自动化任务尚未完成资产召回、规则快照和复用分支')
    const lock = `${this.file(task.id)}.lock`
    try { await mkdir(lock) } catch { throw new Error('该自动化任务已在执行，不能并发重跑同一任务') }
    try {
      const latest = await this.get(task.id, task.principal)
      if (latest.nodes.find(item => item.name === 'EXECUTE')?.status !== 'PENDING')
        throw new Error('该任务已启动执行；请查看现有结果，勿重复触发业务操作')
      task = latest
      await this.node(task, 'EXECUTE', 'RUNNING')
      try {
        const produced = await run()
        // Persist only the result references. Raw failure context can include page data.
        task.execution = { status: produced.status, result: produced.result, reportPath: produced.reportPath,
          reportError: produced.reportError, run: produced.run && { id: runId(produced.run) },
          sessionId: produced.sessionId, evidenceId: produced.evidenceId }
        await this.node(task, 'EXECUTE', task.execution.result === 'PASS' ? 'PASS' : 'FAILED',
          { result: task.execution.result, status: task.execution.status, runId: runId(task.execution.run) })
      } catch (error) {
        task.result = 'FAIL'
        await this.node(task, 'EXECUTE', 'FAILED', undefined, error instanceof Error ? error.message : String(error))
        return task
      }
      return this.finalize(task, binding)
    } finally {
      await rmdir(lock)
    }
  }

  async finalize(task: Workflow, binding?: Binding): Promise<Workflow> {
    if (!task.execution) throw new Error('自动化任务尚无执行结果')
    const execution = task.execution
    if (binding && execution.status !== 'RECORDED' && (execution.sessionId || execution.evidenceId)) {
      try {
        const runs = await callApi<Array<{ id: number; result: string; evidenceSessionId?: number;
          apiEvidenceId?: number }>>(binding,
          `${projectPath(task.projectId)}/automation-assets/${task.assetId}/runs`)
        const recovered = runs.find(item => item.result === execution.result &&
          (task.kind === 'UI' ? item.evidenceSessionId === execution.sessionId
            : item.apiEvidenceId === execution.evidenceId))
        if (recovered) { execution.status = 'RECORDED'; execution.run = { id: recovered.id }; await this.save(task) }
      } catch { /* A failed recovery query must never turn an incomplete task green. */ }
    }
    await this.node(task, 'EVIDENCE', execution.status === 'RECORDED' && runId(execution.run) ? 'PASS' : 'BLOCKED',
      { status: execution.status, runId: runId(execution.run), sessionId: execution.sessionId,
        evidenceId: execution.evidenceId }, execution.status === 'RECORDED' ? undefined : '原始证据或运行结果未完成回写')
    let reportExists = false
    if (execution.reportPath) {
      try { reportExists = (await stat(execution.reportPath)).isFile() } catch { /* Missing report is incomplete. */ }
    }
    await this.node(task, 'REPORT', reportExists ? 'PASS' : 'BLOCKED', { reportPath: execution.reportPath },
      reportExists ? undefined : execution.reportError || '本地报告文件不存在')
    let coverageResult = 'PASS'
    if (task.kind === 'UI') {
      if (!binding || !task.coverageTaskId) throw new Error('UI 任务缺少规则快照或当前连接')
      try {
        const coverage = await callApi<Coverage>(binding,
          `${projectPath(task.projectId)}/ui-coverage/${task.coverageTaskId}`)
        coverageResult = coverage.result
      } catch { coverageResult = 'INCOMPLETE' }
    }
    task.result = execution.result !== 'PASS' ? 'FAIL'
      : execution.status !== 'RECORDED' || !runId(execution.run) || !reportExists || coverageResult !== 'PASS'
        ? 'INCOMPLETE' : 'PASS'
    await this.node(task, 'VERDICT', task.result === 'PASS' ? 'PASS' : task.result === 'FAIL' ? 'FAILED' : 'BLOCKED',
      { result: task.result, caseResult: execution.result, coverageResult,
        reportPath: execution.reportPath, coverageTaskId: task.coverageTaskId })
    return task
  }
}

/** A fixed expected-ID ledger for DSH workflow/subagent batches. Missing agents cannot vanish in summaries. */
export class AutomationSuiteStore {
  constructor(private readonly workflows: AutomationWorkflowStore,
    private readonly root = join(homedir(), '.dsh', 'aitestwork-workflows')) {}

  private file(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('套件任务 ID 无效')
    return join(this.root, `suite-${id}.json`)
  }

  private async save(suite: Suite) {
    suite.updatedAt = new Date().toISOString()
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const temp = join(this.root, `.suite-${suite.id}.${randomUUID()}.tmp`)
    await writeFile(temp, JSON.stringify(suite, null, 2), { flag: 'wx', mode: 0o600 })
    await rename(temp, this.file(suite.id))
  }

  async get(id: string, principal: string) {
    const suite = JSON.parse(await readFile(this.file(id), 'utf8')) as Suite
    if (suite.principal !== principal) throw new Error('套件任务与当前 Hub 连接不匹配')
    return suite
  }

  async start(binding: Binding, projectId: number,
    items: { assetId: number; kind: Kind; targetUrl: string; scenario: string }[]) {
    if (!Number.isSafeInteger(projectId) || projectId < 1 || !Array.isArray(items)
        || items.length < 1 || items.length > 100 || new Set(items.map(item => item.assetId)).size !== items.length)
      throw new Error('套件须有 1–100 个互不重复的资产 ID')
    const now = new Date().toISOString()
    const suite: Suite = { id: randomUUID(), principal: JSON.stringify([binding.serverUrl,
      binding.userId, binding.connectionId]), projectId, createdAt: now, updatedAt: now,
      result: 'RUNNING', items: items.map(item => ({ assetId: item.assetId, kind: item.kind,
        targetOrigin: new URL(item.targetUrl).origin, status: 'PENDING' })) }
    await this.save(suite)
    for (let index = 0; index < items.length; index++) {
      try {
        const flow = await this.workflows.start(binding, { projectId, ...items[index] })
        suite.items[index].workflowId = flow.id
        suite.items[index].status = flow.result === 'BLOCKED' ? 'BLOCKED' : 'READY'
        suite.items[index].error = flow.nodes.find(node => node.status === 'FAILED' || node.status === 'BLOCKED')?.error
      } catch (error) {
        suite.items[index].status = 'BLOCKED'
        suite.items[index].error = error instanceof Error ? error.message : String(error)
      }
      await this.save(suite)
    }
    suite.result = suite.items.some(item => item.status === 'BLOCKED') ? 'INCOMPLETE' : 'RUNNING'
    await this.save(suite)
    return suite
  }

  async finalize(id: string, binding: Binding) {
    const principal = JSON.stringify([binding.serverUrl, binding.userId, binding.connectionId])
    const suite = await this.get(id, principal)
    for (const item of suite.items) {
      if (!item.workflowId) continue
      try {
        let flow = await this.workflows.get(item.workflowId, principal)
        if (flow.execution) flow = await this.workflows.finalize(flow, binding)
        item.status = flow.result
        item.reportPath = flow.execution?.reportPath
        item.error = flow.nodes.find(node => node.status === 'FAILED' || node.status === 'BLOCKED')?.error
      } catch (error) {
        item.status = 'BLOCKED'
        item.error = error instanceof Error ? error.message : String(error)
      }
    }
    suite.result = suite.items.every(item => item.status === 'PASS') ? 'PASS'
      : suite.items.some(item => item.status === 'FAIL') ? 'FAIL' : 'INCOMPLETE'
    await this.save(suite)
    return { ...suite, expected: suite.items.length,
      completed: suite.items.filter(item => item.status === 'PASS' || item.status === 'FAIL').length,
      missingAssetIds: suite.items.filter(item => !['PASS', 'FAIL'].includes(item.status)).map(item => item.assetId) }
  }
}
