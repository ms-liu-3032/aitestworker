import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { mkdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises'
import { callApi, projectPath, type Binding } from './client.js'
import { LocalCoverageStore, type CheckKind } from './local-coverage.js'
import { writeLocalAutomationSuiteReport } from './report.js'

type Kind = 'UI' | 'API'
type NodeName = 'RECALL' | 'RULE_SNAPSHOT' | 'BRANCH' | 'EXECUTE' | 'EVIDENCE' | 'REPORT' | 'VERDICT'
type Node = { name: NodeName; status: 'PENDING' | 'RUNNING' | 'PASS' | 'BLOCKED' | 'FAILED';
  output?: Record<string, unknown>; error?: string; updatedAt?: string }
type Candidate = { scope: string; assetId: number; publicationId?: number; versionNo?: number; matchScore: number }
type Coverage = { taskId: number; result: string; inventoryStatus: string; rules: unknown[]; obligations: unknown[] }
type ServerTask = { id: string; scenario: string; status: string; coverageTaskId?: string;
  candidates: Candidate[]; nodes: { name: NodeName; status: string; output?: Record<string, unknown> }[] }
export type Execution = { status?: string; result?: string; reportPath?: string; reportError?: string;
  run?: unknown; id?: string; sessionId?: number; evidenceId?: number; failureReason?: string;
  durationMs?: number; versionNo?: number;
  evidence?: { screenshotPath?: string; tracePath?: string; apiEvidencePath?: string }; [key: string]: unknown }
const runId = (run: unknown) => run && typeof run === 'object' && 'id' in run &&
  Number.isSafeInteger(run.id) ? Number(run.id) : undefined
export type Workflow = { id: string; principal: string; projectId: number; assetId: number; kind: Kind;
  targetOrigin: string; scenario: string; branch?: 'REUSE' | 'FRESH'; coverageTaskId?: string;
  result: 'RUNNING' | 'BLOCKED' | 'INCOMPLETE' | 'PASS' | 'FAIL';
  nodes: Node[]; execution?: Execution; createdAt: string; updatedAt: string }
export type Suite = { id: string; principal: string; projectId: number; createdAt: string; updatedAt: string;
  result: 'RUNNING' | 'INCOMPLETE' | 'PASS' | 'FAIL' | 'BLOCKED';
  environmentRules?: string[]; reportPath?: string; reportError?: string;
  items: { assetId: number; kind: Kind; targetOrigin: string; scenario: string; workflowId?: string; status: string;
    error?: string; reportPath?: string; caseNo?: string; runId?: number; sessionId?: number; caseResult?: string }[] }
const NODES: NodeName[] = ['RECALL', 'RULE_SNAPSHOT', 'BRANCH', 'EXECUTE', 'EVIDENCE', 'REPORT', 'VERDICT']

/** Persist each transition before continuing. This is a task ledger, not an alternative AITestWork asset database. */
export class AutomationWorkflowStore {
  constructor(private readonly root = join(homedir(), '.dsh', 'aitestwork-workflows')) {}

  private file(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('自动化任务 ID 无效')
    return join(this.root, `${id}.json`)
  }

  async get(id: string, principal: string): Promise<Workflow> {
    const task = JSON.parse(await readFile(this.file(id), 'utf8')) as Workflow
    if (task.principal !== principal) throw new Error('自动化任务与当前 AITestWork 连接不匹配')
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
      for (let offset = 0; offset < 1000; offset += 50) {
        const params = new URLSearchParams({ projectId: String(task.projectId), query: task.scenario,
          assetType: task.kind, offset: String(offset), limit: '50' })
        const page = await callApi<Candidate[]>(binding, `/api/aitestwork/dsh/tools/automation-publications/candidates?${params}`)
        if (!Array.isArray(page)) throw new Error('资产召回结果无效')
        candidates.push(...page)
        if (page.length < 50) break
        if (offset === 950) throw new Error('资产召回超过 1000 条，结果不完整')
      }
      await this.node(task, 'RECALL', 'PASS', { candidateCount: candidates.length, candidates })
      await this.node(task, 'RULE_SNAPSHOT', 'RUNNING')
      if (task.kind === 'UI') {
        const rules = await callApi<{ ruleCode: string; title: string; checkKind: CheckKind; versionNo: number }[]>(
          binding, `${projectPath(task.projectId)}/ui-coverage/rules`)
        if (!Array.isArray(rules)) throw new Error('已审核 UI 规则快照无效')
        const coverage = await new LocalCoverageStore().start(task.targetOrigin,
          rules.map(rule => ({ code: rule.ruleCode, title: rule.title, kind: rule.checkKind })))
        task.coverageTaskId = coverage.id
        await this.node(task, 'RULE_SNAPSHOT', 'PASS', { taskId: coverage.id, rules })
      } else await this.node(task, 'RULE_SNAPSHOT', 'PASS', { rules: [], basis: 'API mapping assertions' })
      await this.node(task, 'BRANCH', 'RUNNING')
      task.branch = candidates.length ? 'REUSE' : 'FRESH'
      await this.node(task, 'BRANCH', 'PASS', { branch: task.branch,
        sourceAssetId: candidates[0]?.assetId, relatedCount: candidates.length })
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
          reportError: produced.reportError, id: typeof produced.id === 'string' ? produced.id : undefined,
          sessionId: produced.sessionId, evidenceId: produced.evidenceId, evidence: produced.evidence,
          durationMs: produced.durationMs, versionNo: produced.versionNo,
          failureReason: typeof produced.failureReason === 'string' ? produced.failureReason.slice(0, 1000) : undefined }
        await this.node(task, 'EXECUTE', task.execution.result === 'PASS' ? 'PASS' : 'FAILED',
          { result: task.execution.result, status: task.execution.status, localRunId: task.execution.id })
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
    const trace = execution.evidence?.tracePath
    const screenshot = execution.evidence?.screenshotPath
    const fileExists = async (path?: string) => !!path && (await stat(path).catch(() => null))?.isFile() === true
    const evidenceReady = execution.status === 'LOCAL_ONLY'
      && (task.kind === 'API' ? await fileExists(execution.evidence?.apiEvidencePath)
        : !!execution.sessionId && await fileExists(trace) && await fileExists(screenshot))
    await this.node(task, 'EVIDENCE', evidenceReady ? 'PASS' : 'BLOCKED',
      { status: execution.status, localRunId: execution.id, sessionId: execution.sessionId,
        tracePath: trace, screenshotPath: screenshot },
      evidenceReady ? undefined : '本地原始证据不完整；不会上传到后端')
    const reportExists = await fileExists(execution.reportPath)
    await this.node(task, 'REPORT', reportExists ? 'PASS' : 'BLOCKED', { reportPath: execution.reportPath },
      reportExists ? undefined : execution.reportError || '本地 PDF 报告文件不存在')
    let resultRecorded = false
    let writeError: string | undefined
    if (evidenceReady && reportExists && binding && execution.id && execution.result
        && Number.isSafeInteger(execution.versionNo) && Number.isSafeInteger(execution.durationMs)) {
      try {
        const sha = async (path: string) => {
          const digest = createHash('sha256')
          for await (const chunk of createReadStream(path)) digest.update(chunk)
          return digest.digest('hex')
        }
        const stored = await callApi<{ id: number; runId?: number }>(binding,
          `${projectPath(task.projectId)}/automation-assets/${task.assetId}/local-runs`, 'POST', {
            versionNo: execution.versionNo, localRunId: execution.id, result: execution.result,
            durationMs: execution.durationMs, reportSha256: await sha(execution.reportPath!),
            traceSha256: trace && await fileExists(trace) ? await sha(trace) : null,
            screenshotSha256: screenshot && await fileExists(screenshot) ? await sha(screenshot) : null,
          })
        execution.run = { id: stored.runId ?? stored.id }
        resultRecorded = Number.isSafeInteger(stored.id) && Number.isSafeInteger(stored.runId)
        await this.save(task)
      } catch (error) { writeError = error instanceof Error ? error.message : String(error) }
    } else writeError = '本地证据、报告或运行摘要尚未准备好，未回写结果'
    let coverageResult = 'PASS'
    if (task.kind === 'UI') {
      try { coverageResult = (await new LocalCoverageStore().get(task.coverageTaskId!)).verdict.result }
      catch { coverageResult = 'INCOMPLETE' }
    }
    task.result = !resultRecorded ? 'INCOMPLETE' : execution.result !== 'PASS' ? 'FAIL'
      : coverageResult !== 'PASS' ? 'INCOMPLETE' : 'PASS'
    await this.node(task, 'VERDICT', task.result === 'PASS' ? 'PASS' : task.result === 'FAIL' ? 'FAILED' : 'BLOCKED',
      { result: task.result, caseResult: execution.result, coverageResult,
        resultRecordId: runId(execution.run),
        reportPath: execution.reportPath, coverageTaskId: task.coverageTaskId },
      writeError || (coverageResult === 'PASS' ? undefined : '本机规则清单尚未确认或未逐项关联执行证据'))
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
    if (suite.principal !== principal) throw new Error('套件任务与当前 AITestWork 连接不匹配')
    return suite
  }

  async start(binding: Binding, projectId: number,
    items: { assetId: number; kind: Kind; targetUrl: string; scenario: string; preflightError?: string }[],
    environmentRules: string[] = []) {
    if (!Number.isSafeInteger(projectId) || projectId < 1 || !Array.isArray(items)
        || items.length < 1 || items.length > 1000 || new Set(items.map(item => item.assetId)).size !== items.length)
      throw new Error('套件须有 1–1000 个互不重复的资产 ID')
    const now = new Date().toISOString()
    const suite: Suite = { id: randomUUID(), principal: JSON.stringify([binding.serverUrl,
      binding.userId, binding.connectionId]), projectId, createdAt: now, updatedAt: now,
      result: 'RUNNING', environmentRules, items: items.map(item => ({ assetId: item.assetId, kind: item.kind,
        targetOrigin: new URL(item.targetUrl).origin, scenario: item.scenario, status: 'PENDING' })) }
    await this.save(suite)
    for (let index = 0; index < items.length; index++) {
      if (items[index].preflightError) {
        suite.items[index].status = 'BLOCKED'
        suite.items[index].error = items[index].preflightError
        await this.save(suite)
        continue
      }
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
        item.runId = runId(flow.execution?.run)
        item.sessionId = flow.execution?.sessionId
        item.caseResult = flow.execution?.result
        item.error = flow.nodes.find(node => node.status === 'FAILED' || node.status === 'BLOCKED')?.error
          || flow.execution?.failureReason
      } catch (error) {
        item.status = 'BLOCKED'
        item.error = error instanceof Error ? error.message : String(error)
      }
    }
    suite.result = suite.items.every(item => item.status === 'PASS') ? 'PASS'
      : suite.items.some(item => item.status === 'FAIL') ? 'FAIL' : 'INCOMPLETE'
    try {
      suite.reportPath = await writeLocalAutomationSuiteReport(join(homedir(), '.dsh', 'aitestwork-reports'), {
        suiteId: suite.id, projectId: suite.projectId, targetCount: suite.items.length,
        environmentRules: suite.environmentRules, coverageConclusion: suite.result,
        items: suite.items.map(item => ({ assetId: item.assetId, caseNo: item.caseNo || `#${item.assetId}`,
          caseTitle: item.scenario, kind: item.kind, result: item.caseResult || item.status,
          status: item.status, runId: item.runId, sessionId: item.sessionId,
          reportPath: item.reportPath, reason: item.error })) })
    } catch (error) {
      suite.result = 'INCOMPLETE'
      suite.reportPath = undefined
      suite.reportError = error instanceof Error ? error.message : String(error)
    }
    await this.save(suite)
    return { ...suite, expected: suite.items.length,
      completed: suite.items.filter(item => item.status === 'PASS' || item.status === 'FAIL').length,
      missingAssetIds: suite.items.filter(item => !['PASS', 'FAIL'].includes(item.status)).map(item => item.assetId) }
  }
}
