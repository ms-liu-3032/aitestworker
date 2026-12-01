import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executionImageLabel, selectAutomationResultImage, writeLocalAutomationReport, writeLocalApiAutomationReport } from '../dist/report.js'

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9l4xAAAAAASUVORK5CYII=', 'base64')

test('interrupted screenshots are not presented as result evidence', () => {
  assert.equal(executionImageLabel('NOT_STARTED', '结果帧'), '动作前阻断现场（不是结果证据）')
  assert.equal(executionImageLabel('INTERRUPTED', '结果帧'), '中断前状态（不是结果证据）')
  assert.equal(executionImageLabel('COMPLETED', '结果帧'), '结果帧')
})

test('result image priority is stop frame, screencast tail, then action tail', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aitest-result-frame-'))
  try {
    await mkdir(join(root, 'screenshots'), { recursive: true })
    await mkdir(join(root, 'screencast', 'frames'), { recursive: true })
    await writeFile(join(root, 'screenshots', 'click-1.png'), pixel)
    await writeFile(join(root, 'screencast', 'frames', '000001.jpg'), pixel)
    await writeFile(join(root, 'screencast', 'manifest.json'), JSON.stringify({ frames: [{ filename: '000001.jpg' }] }))
    assert.equal((await selectAutomationResultImage(root)).label, '录屏末帧')
    await writeFile(join(root, 'screenshots', 'stop-2.png'), pixel)
    assert.equal((await selectAutomationResultImage(root)).label, '结果帧')
    await rm(join(root, 'screenshots', 'stop-2.png'))
    await rm(join(root, 'screencast'), { recursive: true })
    assert.equal((await selectAutomationResultImage(root)).label, '动作末帧')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('UI PDF contains screenshot on a failed run and does not write HTML', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aitest-report-'))
  try {
    const imageDir = join(root, 'traces', '7', 'screenshots')
    await mkdir(imageDir, { recursive: true })
    await writeFile(join(imageDir, 'failure.png'), pixel)
    const path = await writeLocalAutomationReport(root, { projectId: 1, assetId: 2,
      caseNo: 'TC-001', caseTitle: '提交访客失败显示错误', versionNo: 3, sessionId: 7,
      result: 'ASSERTION_FAILURE', durationMs: 1250, stepCount: 4, assertionCount: 1,
      failureReason: '断言内容不符', storageStatus: 'RECORDED', startedAt: Date.now() })
    const bytes = await readFile(path)
    assert.ok(path.endsWith('.pdf'))
    assert.equal(bytes.subarray(0, 4).toString(), '%PDF')
    assert.ok(bytes.includes(Buffer.from('/Subtype /Image')))
    assert.equal((await stat(path)).mode & 0o777, 0o600)
    await assert.rejects(stat(join(root, 'traces', '7', 'report.html')))
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('API PDF is produced without a fabricated screenshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aitest-api-report-'))
  try {
    const path = await writeLocalApiAutomationReport(root, {
      projectId: 1, assetId: 2, caseNo: 'API-1', caseTitle: '查询邀请记录', versionNo: 1,
      requestKey: '9cf2d14e-3a7b-4c0d-a8f9-91cafe52e118', result: 'PASS', durationMs: 800,
      storageStatus: 'RECORDED', startedAt: Date.now(),
      steps: [{ method: 'GET', path: '/items?name=<script>', statusCode: 200, durationMs: 40 }],
      assertions: [{ stepIndex: 0, target: 'STATUS', operator: 'EQUALS', passed: true }],
    })
    const bytes = await readFile(path)
    assert.ok(path.endsWith('.pdf'))
    assert.equal(bytes.subarray(0, 4).toString(), '%PDF')
    assert.equal((await stat(path)).mode & 0o777, 0o600)
  } finally { await rm(root, { recursive: true, force: true }) }
})
