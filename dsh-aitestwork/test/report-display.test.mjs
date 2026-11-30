import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { displayReport } from '../dist/report-display.js'

test('PDF report returns its direct path without an HTML viewer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aitest-report-viewer-'))
  try {
    const file = join(root, 'report.pdf')
    await writeFile(file, '%PDF-1.7')
    assert.equal(displayReport({ reportPath: file, result: 'PASS' }, 'Hub UI', root, false).reportViewerPath, file)
    assert.equal(displayReport({ reportPath: join(root, 'missing.pdf') }, 'Hub API', root, false).reportDisplayError,
      '本地 PDF 报告文件不存在')
  } finally { await rm(root, { recursive: true, force: true }) }
})
