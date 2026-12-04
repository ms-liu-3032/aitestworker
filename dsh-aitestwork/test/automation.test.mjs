import test from 'node:test'
import assert from 'node:assert/strict'
import { checkUiRuntimeParams, executeAutomationAsset, normalizeTableRowSelector, runUiMapping } from '../dist/automation.js'

const binding = { serverUrl: 'https://hub.example', agentToken: 'agent', userToken: 'user', userId: 9, connectionId: 3 }
const mapping = { caseNo: 'TC-001', page: '/visit/newInvitation', steps: [
  { type: 'click', locator: { by: 'text', value: '新增' } },
], assertions: [{ by: 'text', value: '邀请成功' }] }

test('runtime data contract rejects aliases and overlong display data before browser execution', () => {
  const contract = { ...mapping, runtimeData: { visitorCompany: { required: true, maxLength: 8 } },
    steps: [{ type: 'fill', locator: { by: 'label', value: '单位' }, data: '${visitorCompany}' }] }
  assert.throws(() => checkUiRuntimeParams(contract, { company: '测试单位' }), /缺少 visitorCompany.*未知 company.*可用参数 visitorCompany/)
  assert.doesNotThrow(() => checkUiRuntimeParams(contract,
    { visitorCompany: '短名称', sharedAccount: 'user1' }, { allowUnrelated: true }))
  assert.throws(() => checkUiRuntimeParams(contract,
    { company: '测试单位', sharedAccount: 'user1' }, { allowUnrelated: true }), /缺少 visitorCompany.*未知 company/)
  assert.throws(() => checkUiRuntimeParams(contract, { visitorCompany: '超过八个字符的测试单位' }), /长度不能大于 8/)
  assert.doesNotThrow(() => checkUiRuntimeParams(contract, { visitorCompany: '短名称' }))
})

test('prefix and regex text locators support truncated table text', async () => {
  const patterns = []
  const target = { waitFor: async () => {}, count: async () => 1, click: async () => {},
    innerText: async () => '短信单流程SMS1...' }
  const page = { goto: async () => ({ status: () => 200 }),
    getByText(value) { patterns.push(value); return target },
    url: () => 'https://target.example/list', locator: () => ({ innerText: async () => '' }) }
  const result = await runUiMapping(page, { caseNo: 'TC-PREFIX', page: '/list',
    steps: [{ type: 'click', locator: { by: 'textPrefix', value: '短信单流程SMS1' } }],
    assertions: [{ by: 'textRegex', value: '^短信单流程SMS1' }] }, new URL('https://target.example/list'))
  assert.equal(result.result, 'PASS')
  assert.equal(patterns.every(value => value instanceof RegExp), true)
})

test('Ant Design row locators exclude measurement, hidden and fixed-column clone rows', () => {
  const selector = normalizeTableRowSelector('.ant-table-tbody > tr:visible')
  assert.match(selector, /ant-table-measure-row/)
  assert.match(selector, /ant-table-row-hidden/)
  assert.match(selector, /aria-hidden/)
  assert.match(selector, /ant-table-fixed-left/)
  assert.equal(normalizeTableRowSelector('button:visible'), 'button:visible')
  assert.equal(normalizeTableRowSelector(selector), selector)
})

test('UI execution returns per-expectation attribution without relying on logs', async () => {
  const target = { waitFor: async () => {}, count: async () => 1, click: async () => {},
    innerText: async () => '保存成功' }
  const page = { goto: async () => ({ status: () => 200 }), getByText: () => target,
    url: () => 'https://target.example/items', locator: () => ({ innerText: async () => '' }) }
  const result = await runUiMapping(page, { caseNo: 'TC-ATTR', page: '/items',
    expectedOutcomes: [{ id: 'e1', title: '保存后反馈成功' }],
    steps: [{ type: 'click', locator: { by: 'text', value: '保存' } }],
    assertions: [{ by: 'text', value: '保存成功', expected: '保存成功', expectedRef: 'e1', stepIndex: 0 }] },
  new URL('https://target.example/items'))
  assert.equal(result.result, 'PASS')
  assert.deepEqual(result.assertionResults, [{ assertionIndex: 0, expectedRef: 'e1', stepIndex: 0, result: 'PASS' }])
})

function environment({ failClick = false, failUpload = false, reviewStatus = 'APPROVED',
  assetStatus = 'VERIFIED', currentVersion = 1, latestVersion = 1, versionStatus = 'VERIFIED', caseMissing = false,
  locatorCount = 1, visibleCount = 1 } = {}) {
  const calls = []
  const reportInputs = []
  const target = { async waitFor() {}, async count() { return locatorCount },
    nth(index) { return { isVisible: async () => index < visibleCount } },
    async allTextContents() { return Array.from({ length: locatorCount }, (_, index) => `候选按钮 ${index + 1}`) },
    async click() {
    calls.push('click')
    if (failClick) throw new Error(typeof failClick === 'string' ? failClick : 'Timeout waiting for locator')
  } }
  const page = {
    async goto(url) { calls.push(url); return { status: () => 200 } },
    getByText(value) { calls.push(`text:${value}`); return target },
    url() { return 'https://target.example/visit/newInvitation' },
    locator() { return { innerText: async () => '新增 邀请成功' } },
  }
  const capture = {
    async start() { calls.push('start'); return { sessionId: 71 } },
    pageForAutomation() { return page },
    async stop() { calls.push('stop'); if (failUpload) throw new Error('HTTP 502') },
    async writeLocalReport(input) { calls.push(`report:${input.storageStatus}`); reportInputs.push(input); return '/tmp/report-71.html' },
  }
  const fetchMock = async (url, options) => {
    calls.push(`${options.method}:${new URL(url).pathname}`)
    const data = url.endsWith('/automation-assets/5') ? { id: 5, status: assetStatus, reviewStatus, currentVersion, latestVersion, caseMissing }
      : /\/versions\/\d+$/.test(url) ? { versionNo: Number(url.split('/').at(-1)), status: versionStatus, mapping }
      : { id: 91, result: failClick ? 'LOCATOR_FAILURE' : 'PASS' }
    return { ok: true, status: 200, json: async () => ({ success: true, data }) }
  }
  return { calls, reportInputs, capture, fetchMock }
}

test('unreviewed mapping cannot run routinely or start evidence capture', async () => {
  const previous = globalThis.fetch
  const { calls, capture, fetchMock } = environment({ reviewStatus: 'PENDING' })
  globalThis.fetch = fetchMock
  try {
    await assert.rejects(executeAutomationAsset(binding, capture, 18, 5, 'https://target.example'), /审核通过/)
    assert.equal(calls.includes('start'), false)
  } finally { globalThis.fetch = previous }
})

test('orphaned asset cannot run even when its old version was verified', async () => {
  const previous = globalThis.fetch
  const { calls, capture, fetchMock } = environment({ caseMissing: true })
  globalThis.fetch = fetchMock
  try {
    await assert.rejects(executeAutomationAsset(binding, capture, 18, 5, 'https://target.example'), /关联用例已不存在/)
    assert.equal(calls.includes('start'), false)
  } finally { globalThis.fetch = previous }
})

test('degraded asset may validate its newer draft candidate explicitly', async () => {
  const previous = globalThis.fetch
  const { capture, fetchMock } = environment({ assetStatus: 'DEGRADED', currentVersion: 1,
    latestVersion: 2, versionStatus: 'DRAFT' })
  globalThis.fetch = fetchMock
  try {
    const result = await executeAutomationAsset(binding, capture, 18, 5, 'https://target.example', {}, 2)
    assert.equal(result.result, 'PASS')
  } finally { globalThis.fetch = previous }
})

test('verified mapping runs from stored steps and records evidence-backed result', async () => {
  const previous = globalThis.fetch
  const { calls, reportInputs, capture, fetchMock } = environment()
  globalThis.fetch = fetchMock
  try {
    const result = await executeAutomationAsset(binding, capture, 18, 5, 'https://target.example')
    assert.equal(result.mode, 'AITESTWORK')
    assert.equal(result.status, 'RECORDED')
    assert.equal(result.result, 'PASS')
    assert.equal(result.reportPath, '/tmp/report-71.html')
    assert.equal(calls.includes('text:新增'), true)
    assert.equal(calls.includes('stop'), true)
    assert.equal(calls.includes('POST:/api/aitestwork/dsh/tools/projects/18/automation-assets/5/runs'), true)
    assert.equal(result.executionState, 'COMPLETED')
    assert.equal(result.completedStepCount, 1)
    assert.equal(reportInputs[0].executionState, 'COMPLETED')
    assert.equal(reportInputs[0].completedStepCount, 1)
  } finally { globalThis.fetch = previous }
})

test('an action-side failure after dispatch is interrupted, not not-started', async () => {
  const previous = globalThis.fetch
  const { calls, reportInputs, capture, fetchMock } = environment({ failClick: 'Application rejected click after dispatch' })
  globalThis.fetch = fetchMock
  try {
    const result = await executeAutomationAsset(binding, capture, 18, 5, 'https://target.example')
    assert.equal(calls.filter(call => call === 'click').length, 1)
    assert.equal(result.result, 'OTHER_FAILURE')
    assert.equal(result.executionState, 'INTERRUPTED')
    assert.equal(result.completedStepCount, 0)
    assert.equal(reportInputs[0].executionState, 'INTERRUPTED')
    assert.equal(reportInputs[0].completedStepCount, 0)
  } finally { globalThis.fetch = previous }
})

test('log precheck failure never blocks the UI action', async () => {
  let clicked = 0
  const page = { goto: async () => ({ status: () => 200 }), url: () => 'https://target.example/visit',
    waitForResponse: async () => ({ headerValue: async () => null, body: async () => Buffer.from('{}') }),
    getByText: () => ({ waitFor: async () => {}, count: async () => 1, click: async () => { clicked++ } }),
    locator: () => ({ innerText: async () => '邀请成功' }) }
  const result = await runUiMapping(page, { ...mapping,
    steps: [{ ...mapping.steps[0], waitForResponse: { path: '/api/invitations' } }],
    logAssertions: [{ id: 'invite-created', stepIndex: 0, required: true,
      serviceName: 'visitor', purpose: 'BUSINESS_EVENT', expected: 'created' }] },
  new URL('https://target.example/visit'))
  assert.equal(clicked, 1)
  assert.equal(result.result, 'PASS')
  assert.equal(result.executionState, 'COMPLETED')
  assert.equal(result.completedStepCount, 1)
  assert.equal(result.logEvidence[0].result, 'INCONCLUSIVE')
})

test('locator failure is eligible for heal; failed evidence upload leaves run pending', async () => {
  const previous = globalThis.fetch
  const { calls, capture, fetchMock } = environment({ failClick: true, failUpload: true })
  globalThis.fetch = fetchMock
  try {
    const result = await executeAutomationAsset(binding, capture, 18, 5, 'https://target.example')
    assert.equal(result.status, 'EVIDENCE_PENDING')
    assert.equal(result.result, 'LOCATOR_FAILURE')
    assert.equal(result.runPayload.evidenceSessionId, 71)
    assert.equal(calls.some(call => call.endsWith('/runs')), false)
  } finally { globalThis.fetch = previous }
})

test('strict and invisible locator failures explain counts and the next selector action', async () => {
  const previous = globalThis.fetch
  try {
    let env = environment({ failClick: 'strict mode violation: resolved to 2 elements', locatorCount: 2, visibleCount: 2 })
    globalThis.fetch = env.fetchMock
    let result = await executeAutomationAsset(binding, env.capture, 18, 5, 'https://target.example')
    assert.match(result.failureReason, /2 个匹配.*within.*nth/)
    env = environment({ failClick: 'Timeout waiting for locator', locatorCount: 3, visibleCount: 0 })
    globalThis.fetch = env.fetchMock
    result = await executeAutomationAsset(binding, env.capture, 18, 5, 'https://target.example')
    assert.match(result.failureReason, /3 个匹配但全部不可见/)
  } finally { globalThis.fetch = previous }
})

test('closed browser is an environment failure and cannot trigger locator self-heal', async () => {
  const previous = globalThis.fetch
  const { capture, fetchMock } = environment({ failClick: 'Target page, context or browser has been closed' })
  globalThis.fetch = fetchMock
  try {
    const result = await executeAutomationAsset(binding, capture, 18, 5, 'https://target.example')
    assert.equal(result.result, 'ENVIRONMENT_FAILURE')
    assert.equal(result.selfHealAllowed, false)
  } finally { globalThis.fetch = previous }
})

test('failed run write returns a retryable payload after evidence upload', async () => {
  const previous = globalThis.fetch
  const { capture, fetchMock } = environment()
  globalThis.fetch = async (url, options) => {
    if (new URL(url).pathname.endsWith('/runs')) return {
      ok: false, status: 503, json: async () => ({ success: false, message: '服务暂不可用' }),
    }
    return fetchMock(url, options)
  }
  try {
    const result = await executeAutomationAsset(binding, capture, 18, 5, 'https://target.example')
    assert.equal(result.status, 'RUN_WRITE_PENDING')
    assert.equal(result.runPayload.result, 'PASS')
    assert.equal(result.runPayload.evidenceSessionId, 71)
  } finally { globalThis.fetch = previous }
})
