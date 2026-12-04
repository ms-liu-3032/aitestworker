import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { displayReport } from '../dist/report-display.js'

test('PDF report is validated without opening an OS viewer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aitest-report-viewer-'))
  try {
    const file = join(root, 'report.pdf')
    await writeFile(file, '%PDF-1.7')
    assert.deepEqual(displayReport({ reportPath: file, result: 'PASS' }, 'AITestWork UI', root), {})
    assert.equal(displayReport({ reportPath: join(root, 'missing.pdf') }, 'AITestWork API', root, false).reportDisplayError,
      '本地 PDF 报告文件不存在')
  } finally { await rm(root, { recursive: true, force: true }) }
})
