import test from 'node:test'
import assert from 'node:assert/strict'
import { selectProjectAutomationAssets } from '../dist/automation-suite-selection.js'

const binding = { serverUrl: 'https://hub.example', agentToken: 'token', userId: 3, connectionId: 4 }

test('full-project selector pages through every asset and preflights injected UI data', async () => {
  const previous = globalThis.fetch
  const paths = []
  globalThis.fetch = async url => {
    const path = new URL(url).pathname + new URL(url).search
    paths.push(path)
    let data
    if (path.includes('/page?page=1')) data = { items: [
      { id: 1, assetType: 'UI', status: 'VERIFIED', reviewStatus: 'APPROVED', currentVersion: 2 },
      { id: 2, assetType: 'UI', status: 'ARCHIVED', currentVersion: 1 },
    ], total: 3, page: 1, pageSize: 100 }
    else if (path.includes('/page?page=2')) data = { items: [
      { id: 3, assetType: 'API', status: 'VERIFIED', reviewStatus: 'APPROVED', currentVersion: 1 },
    ], total: 3, page: 2, pageSize: 100 }
    else if (path.endsWith('/automation-assets/1/versions/2')) data = { mapping: {
      caseNo: 'TC-1', page: '/visitor', regressionTier: 'SMOKE', steps: [
        { type: 'fill', locator: { by: 'label', value: '手机号' }, data: '${phone}' }],
      assertions: [{ by: 'text', value: '操作成功' }],
    } }
    else if (path.endsWith('/automation-assets/3/versions/1')) data = { mapping: {
      caseNo: 'TC-3', regressionTier: 'EXTENDED', runtimeData: { tenantId: { required: true } },
      steps: [{ method: 'GET', path: '/tenants/${tenantId}' }],
      assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQ', expected: 200 }],
    } }
    else throw new Error(`unexpected ${path}`)
    return Response.json({ success: true, data })
  }
  try {
    const result = await selectProjectAutomationAssets(binding, 5, {}, {})
    assert.deepEqual(result.map(item => item.asset.id), [1, 3])
    assert.match(result[0].preflightError, /phone/)
    assert.match(result[1].preflightError, /tenantId/)
    assert.equal(paths.filter(path => path.includes('/page?')).length, 2)
    const injected = await selectProjectAutomationAssets(binding, 5,
      { phone: 'test-phone', tenantId: 'TENANT-A', sharedAccount: 'user1' }, {})
    assert.equal(injected[0].preflightError, undefined)
    assert.equal(injected[1].preflightError, undefined)
    const smoke = await selectProjectAutomationAssets(binding, 5,
      { phone: 'test-phone', tenantId: 'TENANT-A' }, {}, 'SMOKE')
    assert.deepEqual(smoke.map(item => item.asset.id), [1])
  } finally { globalThis.fetch = previous }
})

test('truncated inventory fails closed', async () => {
  const previous = globalThis.fetch
  globalThis.fetch = async () => Response.json({ success: true,
    data: { items: [], total: 99, page: 1, pageSize: 100 } })
  try { await assert.rejects(selectProjectAutomationAssets(binding, 5, {}, {}), /截断/) }
  finally { globalThis.fetch = previous }
})
