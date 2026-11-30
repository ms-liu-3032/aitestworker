import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../dist/index.js'

test('public run tool cannot reach Playwright when required recall fails', async () => {
  const prior = globalThis.fetch
  const tools = new Map()
  const calls = []
  let workflowId
  try {
    apply({
      tools: { register(tool) { tools.set(tool.name, tool) } },
      commands: { register() {} }, skills: { register() {} }, systemPrompt: { section() {} },
      credentials: { async resolve() { return { value: JSON.stringify({ serverUrl: 'https://hub.example',
        userToken: 'user', agentToken: 'agent', userId: 7, connectionId: 8 }) } } },
    })
    globalThis.fetch = async url => {
      const path = new URL(url).pathname
      calls.push(path)
      if (path.endsWith('/automation-assets/12')) return { ok: true, status: 200,
        json: async () => ({ success: true, data: { caseKind: 'DRAFT', caseId: 3, caseNo: 'DSH-3' } }) }
      if (path.endsWith('/drafts/3')) return { ok: true, status: 200,
        json: async () => ({ success: true, data: { draft: { caseTitle: '访客必填', moduleName: '/邀请' } } }) }
      throw new Error('Hub recall unavailable')
    }
    const result = JSON.parse(await tools.get('aitestwork_run_auto_asset').execute({ projectId: 2,
      assetId: 12, targetUrl: 'https://app.example/', versionNo: 1 }))
    assert.equal(result.status, 'WORKFLOW_BLOCKED')
    assert.equal(result.result, 'BLOCKED')
    assert.ok(result.workflowId)
    workflowId = result.workflowId
    assert.deepEqual(calls.map(path => path.split('/').at(-1)), ['12', '3', 'candidates'])
  } finally {
    globalThis.fetch = prior
    if (workflowId) await rm(join(homedir(), '.dsh', 'aitestwork-workflows', `${workflowId}.json`), { force: true })
  }
})
