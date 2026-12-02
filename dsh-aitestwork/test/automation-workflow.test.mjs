import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { AutomationWorkflowStore, AutomationSuiteStore } from '../dist/automation-workflow.js'

const binding = { serverUrl: 'https://hub.example', agentToken: 'test', userToken: 'test', userId: 7, connectionId: 8 }
function stub(candidates) {
  const calls = []
  let nextId = 40
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url).pathname
    calls.push([path, options.method || 'GET', options.body])
    const data = path.endsWith('/candidates') ? candidates
      : path.endsWith('/ui-coverage/rules') ? [{ ruleCode: 'UI_REQUIRED_FIELD', title: '必填项', checkKind: 'FIELD_PAIR', versionNo: 2 }]
      : path.endsWith('/local-runs') && options.method === 'POST' ? { id: nextId++, runId: 100 + nextId } : null
    if (data === null) throw new Error(`unexpected ${path}`)
    return { ok: true, status: 200, json: async () => ({ success: true, data }) }
  }
  return calls
}
async function files(root) {
  const reportPath = join(root, `${randomUUID()}.pdf`)
  const apiEvidencePath = join(root, `${randomUUID()}.json`)
  await writeFile(reportPath, '%PDF-test')
  await writeFile(apiEvidencePath, JSON.stringify({ checks: [] }))
  return { reportPath, apiEvidencePath }
}
function execution(paths) { return { id: randomUUID(), status: 'LOCAL_ONLY', versionNo: 1,
  result: 'PASS', durationMs: 50, reportPath: paths.reportPath,
  evidence: { apiEvidencePath: paths.apiEvidencePath }, failureContext: { body: 'private customer data' } } }

test('workflow reads reusable candidates and reviewed rules before running', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    const calls = stub([{ scope: 'PROJECT', assetId: 11, matchScore: 9 }])
    const store = new AutomationWorkflowStore(root)
    const flow = await store.start(binding, { projectId: 2, assetId: 12, kind: 'UI',
      scenario: '访客邀请必填', targetUrl: 'https://app.example/' })
    assert.equal(flow.result, 'RUNNING')
    assert.equal(flow.branch, 'REUSE')
    assert.equal(flow.nodes.find(item => item.name === 'BRANCH').output.sourceAssetId, 11)
    assert.equal(flow.nodes.find(item => item.name === 'RULE_SNAPSHOT').output.rules[0].versionNo, 2)
    assert.ok(flow.coverageTaskId)
    assert.equal((await store.get(flow.id, flow.principal)).result, 'RUNNING')
    await assert.rejects(store.get(flow.id, 'another-user'), /不匹配/)
    assert.deepEqual(calls.map(item => item[0].split('/').at(-1)), ['candidates', 'rules'])
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('API result writes only digests and outcome to Hub; report and evidence stay local', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    const paths = await files(root)
    const calls = stub([])
    const store = new AutomationWorkflowStore(root)
    const flow = await store.start(binding, { projectId: 2, assetId: 9, kind: 'API',
      scenario: '查询访客接口', targetUrl: 'https://api.example/' })
    assert.equal(flow.branch, 'FRESH')
    const result = await store.execute(flow, async () => execution(paths), binding)
    assert.equal(result.result, 'PASS')
    assert.equal(result.nodes.find(item => item.name === 'EVIDENCE').status, 'PASS')
    assert.equal(result.nodes.find(item => item.name === 'REPORT').status, 'PASS')
    const posted = calls.find(([path, method]) => path.endsWith('/local-runs') && method === 'POST')
    assert.ok(posted)
    const body = JSON.parse(posted[2])
    assert.equal(body.result, 'PASS')
    assert.match(body.reportSha256, /^[a-f0-9]{64}$/)
    assert.equal(body.traceSha256, null)
    assert.doesNotMatch(posted[2], /apiEvidencePath|private customer data|PDF-test/)
    assert.doesNotMatch(JSON.stringify(await store.get(flow.id, flow.principal)), /private customer data/)
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('missing recall fails closed without running', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    globalThis.fetch = async () => { throw new Error('Hub unavailable') }
    const store = new AutomationWorkflowStore(root)
    const flow = await store.start(binding, { projectId: 2, assetId: 12, kind: 'API',
      scenario: '查询接口', targetUrl: 'https://app.example/' })
    assert.equal(flow.result, 'BLOCKED')
    assert.equal(flow.nodes.find(item => item.name === 'RECALL').status, 'FAILED')
    await assert.rejects(store.execute(flow, async () => ({ result: 'PASS' }), binding), /尚未完成/)
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('missing local evidence never posts result and remains incomplete', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    const paths = await files(root)
    const calls = stub([])
    const store = new AutomationWorkflowStore(root)
    const flow = await store.start(binding, { projectId: 2, assetId: 9, kind: 'API',
      scenario: '查询接口', targetUrl: 'https://api.example/' })
    const result = await store.execute(flow, async () => execution({ ...paths, apiEvidencePath: '/missing/evidence.json' }), binding)
    assert.equal(result.result, 'INCOMPLETE')
    assert.equal(calls.filter(([path]) => path.endsWith('/local-runs')).length, 0)
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('suite reports missing fixed asset IDs and finishes when all local results exist', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    const paths = await files(root)
    stub([])
    const workflows = new AutomationWorkflowStore(root)
    const suites = new AutomationSuiteStore(workflows, root)
    const suite = await suites.start(binding, 2, [
      { assetId: 8, kind: 'API', scenario: '查询访客', targetUrl: 'https://api.example/' },
      { assetId: 9, kind: 'API', scenario: '新增访客', targetUrl: 'https://api.example/' },
    ])
    assert.equal(suite.executionPlan.mode, 'DIRECT')
    assert.deepEqual(suite.executionPlan.groups[0].assetIds, [8, 9])
    assert.equal(suite.executionPlan.groups[0].maxConcurrency, 4)
    const first = await workflows.get(suite.items[0].workflowId, suite.principal)
    await workflows.execute(first, async () => execution(paths), binding)
    const partial = await suites.finalize(suite.id, binding)
    assert.equal(partial.result, 'INCOMPLETE')
    assert.deepEqual(partial.missingAssetIds, [9])
    assert.equal(partial.reportPath, undefined)
    assert.match(partial.reportError, /尚未全部执行/)
    const second = await workflows.get(suite.items[1].workflowId, suite.principal)
    await workflows.execute(second, async () => execution(paths), binding)
    const complete = await suites.finalize(suite.id, binding)
    assert.equal(complete.result, 'PASS')
    assert.deepEqual(complete.missingAssetIds, [])
    assert.equal(complete.closeoutStatus, 'COMPLETE')
    assert.equal(complete.reportCreated, true)
    const repeated = await suites.finalize(suite.id, binding)
    assert.equal(repeated.reportPath, complete.reportPath)
    assert.equal(repeated.reportCreated, false)
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('suite closeout persists paged actions and requires evidence or human confirmation', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    stub([])
    const workflows = new AutomationWorkflowStore(root)
    const suites = new AutomationSuiteStore(workflows, root)
    const suite = await suites.start(binding, 2, [{ assetId: 18, kind: 'UI', scenario: '待审核映射',
      targetUrl: 'https://ui.example/', preflightError: '资产尚未完成验证和审核，不能日常复跑' }])
    const final = await suites.finalize(suite.id, binding)
    assert.equal(final.result, 'INCOMPLETE')
    assert.equal(final.closeoutStatus, 'WAITING_HUMAN')
    assert.equal(final.waitingHumanCount, 1)
    const first = await suites.listActions(suite.id, suite.principal, { page: 1, size: 1 })
    assert.equal(first.total, 1)
    assert.equal(first.items[0].category, 'HUMAN_REVIEW')
    assert.equal(first.items[0].authority, 'HUMAN')
    await suites.resolveAction(suite.id, first.items[0].id, suite.principal, 'RESOLVED', '管理员已审核 v2')
    assert.equal((await suites.listActions(suite.id, suite.principal)).closeoutStatus, 'COMPLETE')
    const actions = await suites.addActions(suite.id, suite.principal, [{ assetId: 18,
      category: 'SOURCE_GOVERNANCE', title: '修复错误复用源', detail: '发布语义与归属用例不一致',
      nextAction: '撤回错误发布并重新验证' }])
    assert.equal(actions.closeoutStatus, 'ACTION_REQUIRED')
    const pluginAction = actions.items.find(item => item.category === 'SOURCE_GOVERNANCE')
    await assert.rejects(suites.resolveAction(suite.id, pluginAction.id, suite.principal,
      'RESOLVED', '已修复'), /必须提供/)
    const resolved = await suites.resolveAction(suite.id, pluginAction.id, suite.principal,
      'RESOLVED', '已撤回错误发布并创建正确版本', 'publication:88')
    assert.equal(resolved.closeoutStatus, 'COMPLETE')
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})
