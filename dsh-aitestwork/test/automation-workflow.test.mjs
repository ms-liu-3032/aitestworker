import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AutomationWorkflowStore, AutomationSuiteStore } from '../dist/automation-workflow.js'

const binding = { serverUrl: 'https://hub.example', agentToken: 'test', userToken: 'test',
  userId: 7, connectionId: 8 }
function stub(candidates, verdict = 'INVENTORY_UNCONFIRMED') {
  const calls = []
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname
    calls.push([path, options.method])
    const data = path.endsWith('/candidates') ? candidates
      : path.endsWith('/ui-coverage') ? { taskId: 19, result: verdict, rules: [
        { ruleCode: 'UI_REQUIRED_FIELD', ruleVersion: 2, applicability: 'UNKNOWN' }], obligations: [] }
        : path.endsWith('/ui-coverage/19') ? { taskId: 19, result: verdict, rules: [], obligations: [] }
          : path.endsWith('/runs') ? [] : null
    if (data === null) throw new Error(`unexpected ${path}`)
    return { ok: true, status: 200, json: async () => ({ success: true, data }) }
  }
  return calls
}

test('workflow persists recall, versioned rule snapshot and keeps a derived target on the reuse branch', async () => {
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
    assert.equal(flow.nodes.find(item => item.name === 'RULE_SNAPSHOT').output.rules[0].ruleVersion, 2)
    assert.equal((await store.get(flow.id, flow.principal)).result, 'RUNNING')
    await assert.rejects(store.get(flow.id, 'another-user'), /不匹配/)
    const after = await store.execute(flow, async () => { throw new Error('runner failed') }, binding)
    assert.equal(after.result, 'FAIL')
    assert.deepEqual(calls.map(item => item[0].split('/').at(-1)), ['candidates', 'ui-coverage'])
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('case PASS remains INCOMPLETE until recorded evidence, local report and UI rule verdict pass', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  const report = join(root, 'report.html')
  try {
    await writeFile(report, '<html>report</html>')
    stub([{ scope: 'PROJECT', assetId: 12, matchScore: 9 }])
    const store = new AutomationWorkflowStore(root)
    const flow = await store.start(binding, { projectId: 2, assetId: 12, kind: 'UI',
      scenario: '访客邀请必填', targetUrl: 'https://app.example/' })
    let performed = 0
    const after = await store.execute(flow, async () => { performed++
      return { status: 'RECORDED', result: 'PASS', run: { id: 44 }, reportPath: report,
        failureContext: { body: 'private customer data' } }
    }, binding)
    assert.equal(performed, 1)
    assert.equal(after.branch, 'REUSE')
    assert.equal(after.result, 'INCOMPLETE')
    assert.equal(after.nodes.find(item => item.name === 'EVIDENCE').status, 'PASS')
    assert.equal(after.nodes.find(item => item.name === 'REPORT').status, 'PASS')
    assert.doesNotMatch(JSON.stringify(await store.get(after.id, after.principal)), /private customer data/)
    stub([{ scope: 'PROJECT', assetId: 12, matchScore: 9 }], 'PASS')
    assert.equal((await store.finalize(after, binding)).result, 'PASS')
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('incomplete recall fails closed and never calls the runner', async () => {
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

test('API workflow reaches PASS only with a stored run and a real local report', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    const report = join(root, 'api-report.html')
    await writeFile(report, '<html>API assertions</html>')
    const calls = stub([])
    const store = new AutomationWorkflowStore(root)
    const flow = await store.start(binding, { projectId: 2, assetId: 9, kind: 'API',
      scenario: '查询访客接口', targetUrl: 'https://api.example/' })
    assert.equal(flow.branch, 'FRESH')
    const result = await store.execute(flow, async () => ({ status: 'RECORDED', result: 'PASS',
      run: { id: 61 }, evidenceId: 12, reportPath: report }), binding)
    assert.equal(result.result, 'PASS')
    assert.ok(calls.every(([path]) => !path.includes('ui-coverage')))
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})

test('suite keeps the fixed asset inventory and reports the missing ID until every run is complete', async () => {
  const prior = globalThis.fetch
  const root = await mkdtemp(join(tmpdir(), 'aitest-flow-'))
  try {
    stub([])
    const workflows = new AutomationWorkflowStore(root)
    const suites = new AutomationSuiteStore(workflows, root)
    const suite = await suites.start(binding, 2, [
      { assetId: 8, kind: 'API', scenario: '查询访客', targetUrl: 'https://api.example/' },
      { assetId: 9, kind: 'API', scenario: '新增访客', targetUrl: 'https://api.example/' },
    ])
    assert.equal(suite.items.length, 2)
    const report = join(root, 'report.html')
    await writeFile(report, '<html>report</html>')
    const first = await workflows.get(suite.items[0].workflowId, suite.principal)
    await workflows.execute(first, async () => ({ status: 'RECORDED', result: 'PASS',
      run: { id: 81 }, reportPath: report }), binding)
    const partial = await suites.finalize(suite.id, binding)
    assert.equal(partial.result, 'INCOMPLETE')
    assert.deepEqual(partial.missingAssetIds, [9])
    assert.equal(partial.completed, 1)
    const second = await workflows.get(suite.items[1].workflowId, suite.principal)
    await workflows.execute(second, async () => ({ status: 'RECORDED', result: 'PASS',
      run: { id: 82 }, reportPath: report }), binding)
    const complete = await suites.finalize(suite.id, binding)
    assert.equal(complete.result, 'PASS')
    assert.deepEqual(complete.missingAssetIds, [])
  } finally { globalThis.fetch = prior; await rm(root, { recursive: true, force: true }) }
})
