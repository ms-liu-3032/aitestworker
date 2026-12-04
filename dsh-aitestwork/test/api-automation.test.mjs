import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { executeApiAutomationAsset, validateApiMapping } from '../dist/api-automation.js'

test('API mapping rejects unsupported methods and invalid assertion indices before network execution', () => {
  const base = { caseNo: 'TC-1', steps: [{ method: 'GET', path: '/health' }],
    assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 200 }] }
  assert.doesNotThrow(() => validateApiMapping(base))
  assert.throws(() => validateApiMapping({ ...base, steps: [{ method: 'TRACE', path: '/health' }] }), /无效请求方法/)
  assert.throws(() => validateApiMapping({ ...base,
    assertions: [{ stepIndex: 1, target: 'STATUS', operator: 'EQ', expected: 200 }] }), /无效断言/)
})

test('API mapping validates runtime data, knowledge provenance and expectation attribution', () => {
  const attributed = { schemaVersion: 3, caseNo: 'TC-API-CONTRACT', regressionTier: 'SMOKE', runtimeData: {
    tenantId: { required: true, minLength: 2, maxLength: 20, pattern: '^[A-Z0-9]+$' },
  }, knowledgeRefs: [{ type: 'TOM', id: 72 }, { type: 'WIKI', id: 'sms-template' }],
  expectedOutcomes: [{ id: 'e1', title: '查询成功', automation: 'REQUIRED' }],
  steps: [{ method: 'GET', path: '/tenants/${tenantId}' }],
  assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 200, expectedRef: 'e1' }] }
  assert.doesNotThrow(() => validateApiMapping(attributed))
  assert.throws(() => validateApiMapping({ ...attributed,
    assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 200 }] }), /没有主断言/)
  assert.throws(() => validateApiMapping({ ...attributed,
    runtimeData: { tenantId: { pattern: '[' } } }), /正则无效/)
  assert.throws(() => validateApiMapping({ ...attributed, knowledgeRefs: [] }), /schemaVersion 3/)
})

const binding = { serverUrl: 'https://hub.example', agentToken: 'agent', userToken: 'user', userId: 9, connectionId: 3 }
const mapping = { caseNo: 'TC-API-1', steps: [
  { method: 'POST', path: '/login', body: { password: '${secret:LOGIN_PASS}' }, extract: { access: '$.token', id: '$.id' } },
  { method: 'GET', path: '/items/${id}', headers: { Authorization: 'Bearer ${access}' } },
], assertions: [
  { stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 200 },
  { stepIndex: 1, target: 'STATUS', operator: 'EQ', expected: 200 },
  { stepIndex: 1, target: 'JSON', path: '$.ok', operator: 'EQ', expected: true },
] }

async function fixture() {
  const calls = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    calls.push({ path: request.url, method: request.method, body, authorization: request.headers.authorization })
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/login') {
      response.end(JSON.stringify({ token: 'local-session-secret', id: 42 }))
    } else if (request.url === '/items/42' && request.headers.authorization === 'Bearer local-session-secret') {
      response.end(JSON.stringify({ ok: true, token: 'response-secret' }))
    } else {
      response.statusCode = 404
      response.end(JSON.stringify({ ok: false }))
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return { server, calls, targetUrl: `http://127.0.0.1:${server.address().port}` }
}

test('local API runner passes chained requests and stores redacted evidence without a browser', async () => {
  const { server, calls, targetUrl } = await fixture()
  const reportRoot = await mkdtemp(join(tmpdir(), 'aitest-api-report-'))
  const originalFetch = globalThis.fetch
  const originalSecret = process.env.AITESTWORK_API_SECRET_LOGIN_PASS
  process.env.AITESTWORK_API_SECRET_LOGIN_PASS = 'local-password-secret'
  const saved = []
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith(binding.serverUrl)) return originalFetch(url, options)
    const path = new URL(url).pathname
    if (options.body) saved.push({ path, body: JSON.parse(options.body) })
    const data = path.endsWith('/automation-assets/5')
      ? { id: 5, assetType: 'API', status: 'DRAFT', reviewStatus: 'PENDING', currentVersion: 1 }
      : path.endsWith('/versions/1') ? { versionNo: 1, status: 'DRAFT', mapping }
      : path.endsWith('/api-evidence') ? { id: 99 } : { id: 100 }
    return Response.json({ success: true, data })
  }
  try {
    const result = await executeApiAutomationAsset(binding, 18, 5, targetUrl, {}, 1, reportRoot)
    assert.equal(result.status, 'RECORDED')
    assert.equal(result.result, 'PASS')
    assert.match(result.reportPath, /\/reports\/api\/18\/5\/[^/]+\.pdf$/)
    const report = await readFile(result.reportPath)
    assert.equal(report.subarray(0, 4).toString(), '%PDF')
    assert.equal((await stat(result.reportPath)).mode & 0o777, 0o600)
    assert.equal(report.includes('local-password-secret'), false)
    assert.equal(report.includes('local-session-secret'), false)
    assert.equal(report.includes('response-secret'), false)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].authorization, 'Bearer local-session-secret')
    assert.equal(saved[0].body.evidence.steps.length, 2)
    assert.equal(saved[0].body.evidence.assertions.length, 3)
    assert.equal(saved[1].body.apiEvidenceId, 99)
    assert.equal(JSON.stringify(saved).includes('local-password-secret'), false)
    assert.equal(JSON.stringify(saved).includes('local-session-secret'), false)
    assert.equal(JSON.stringify(saved).includes('response-secret'), false)
  } finally {
    globalThis.fetch = originalFetch
    if (originalSecret === undefined) delete process.env.AITESTWORK_API_SECRET_LOGIN_PASS
    else process.env.AITESTWORK_API_SECRET_LOGIN_PASS = originalSecret
    await new Promise(resolve => server.close(resolve))
    await rm(reportRoot, { recursive: true, force: true })
  }
})

test('failed API assertion is recorded as failure rather than PASS', async () => {
  const { server, targetUrl } = await fixture()
  const reportRoot = await mkdtemp(join(tmpdir(), 'aitest-api-report-'))
  const originalFetch = globalThis.fetch
  const originalSecret = process.env.AITESTWORK_API_SECRET_LOGIN_PASS
  process.env.AITESTWORK_API_SECRET_LOGIN_PASS = 'local-password-secret'
  const saved = []
  globalThis.fetch = async (url, options) => {
    if (!String(url).startsWith(binding.serverUrl)) return originalFetch(url, options)
    const path = new URL(url).pathname
    if (options.body) saved.push(JSON.parse(options.body))
    const data = path.endsWith('/automation-assets/5')
      ? { id: 5, assetType: 'API', status: 'DRAFT', reviewStatus: 'PENDING', currentVersion: 1 }
      : path.endsWith('/versions/1') ? { versionNo: 1, status: 'DRAFT', mapping: {
        ...mapping, assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 201 }],
      } } : path.endsWith('/api-evidence') ? { id: 99 } : { id: 100 }
    return Response.json({ success: true, data })
  }
  try {
    const result = await executeApiAutomationAsset(binding, 18, 5, targetUrl, {}, 1, reportRoot)
    assert.equal(result.result, 'ASSERTION_FAILURE')
    assert.equal(saved[0].result, 'ASSERTION_FAILURE')
    assert.equal(saved[0].evidence.assertions[0].passed, false)
    assert.equal(saved[1].result, 'ASSERTION_FAILURE')
    assert.equal((await readFile(result.reportPath)).subarray(0, 4).toString(), '%PDF')
  } finally {
    globalThis.fetch = originalFetch
    if (originalSecret === undefined) delete process.env.AITESTWORK_API_SECRET_LOGIN_PASS
    else process.env.AITESTWORK_API_SECRET_LOGIN_PASS = originalSecret
    await new Promise(resolve => server.close(resolve))
    await rm(reportRoot, { recursive: true, force: true })
  }
})

test('API execution still writes an honest local report when AITestWork writeback is pending', async () => {
  const { server, targetUrl } = await fixture()
  const reportRoot = await mkdtemp(join(tmpdir(), 'aitest-api-report-'))
  const originalFetch = globalThis.fetch
  const simple = { caseNo: 'TC-API-1', steps: [{ method: 'GET', path: '/missing' }],
    assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 404 }] }
  try {
    for (const failedPath of ['/api-evidence', '/runs']) {
      globalThis.fetch = async (url, options) => {
        if (!String(url).startsWith(binding.serverUrl)) return originalFetch(url, options)
        const path = new URL(url).pathname
        if (path.endsWith(failedPath)) return Response.json({ success: false, message: '暂不可用' }, { status: 503 })
        const data = path.endsWith('/automation-assets/5')
          ? { id: 5, assetType: 'API', status: 'DRAFT', reviewStatus: 'PENDING', currentVersion: 1 }
          : path.endsWith('/versions/1') ? { versionNo: 1, status: 'DRAFT', mapping: simple }
            : { id: 99 }
        return Response.json({ success: true, data })
      }
      const result = await executeApiAutomationAsset(binding, 18, 5, targetUrl, {}, 1, reportRoot)
      assert.equal(result.status, failedPath === '/api-evidence' ? 'EVIDENCE_PENDING' : 'RUN_WRITE_PENDING')
      assert.equal(result.result, 'PASS')
      assert.equal((await readFile(result.reportPath)).subarray(0, 4).toString(), '%PDF')
    }
  } finally {
    globalThis.fetch = originalFetch
    await new Promise(resolve => server.close(resolve))
    await rm(reportRoot, { recursive: true, force: true })
  }
})

test('local-only API execution keeps evidence on disk and never posts raw evidence', async () => {
  const { server, targetUrl } = await fixture()
  const reportRoot = await mkdtemp(join(tmpdir(), 'aitest-api-local-'))
  const previous = globalThis.fetch
  const posted = []
  globalThis.fetch = async (url, options = {}) => {
    if (!String(url).startsWith(binding.serverUrl)) return previous(url, options)
    const path = new URL(url).pathname
    if (options.method === 'POST') posted.push(path)
    const data = path.endsWith('/automation-assets/5')
      ? { id: 5, assetType: 'API', status: 'DRAFT', reviewStatus: 'PENDING', currentVersion: 1, latestVersion: 1 }
      : path.endsWith('/versions/1') ? { versionNo: 1, status: 'DRAFT', mapping: {
        caseNo: 'TC-LOCAL', steps: [{ method: 'GET', path: '/login' }],
        assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 200 }],
      } } : null
    if (data === null) throw new Error(`unexpected ${path}`)
    return Response.json({ success: true, data })
  }
  try {
    const run = await executeApiAutomationAsset(binding, 18, 5, targetUrl, {}, 1,
      reportRoot, undefined, '本地接口测试', true)
    assert.equal(run.status, 'LOCAL_ONLY')
    assert.equal(run.result, 'PASS')
    assert.equal(posted.length, 0)
    assert.equal((await stat(run.evidence.apiEvidencePath)).isFile(), true)
    assert.equal((await readFile(run.reportPath)).subarray(0, 4).toString(), '%PDF')
    await rm(dirname(run.evidence.apiEvidencePath), { recursive: true, force: true })
  } finally {
    globalThis.fetch = previous
    await new Promise(resolve => server.close(resolve))
    await rm(reportRoot, { recursive: true, force: true })
  }
})
