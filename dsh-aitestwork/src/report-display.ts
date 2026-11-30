import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

/** Open the generated PDF in the OS viewer. No report browser window is retained. */
export function displayReport(run: { reportPath?: string; result?: string; reportError?: string },
    _kind: string, _root?: string, open = true):
    { reportViewerPath?: string; reportDisplayError?: string } {
  if (!run.reportPath) return {}
  try {
    const file = resolve(run.reportPath)
    if (!file.toLowerCase().endsWith('.pdf') || !statSync(file, { throwIfNoEntry: false })?.isFile())
      throw new Error('本地 PDF 报告文件不存在')
    if (open) {
      const command = process.platform === 'darwin' ? 'open' : process.platform === 'linux' ? 'xdg-open' : null
      if (command) {
        const launched = spawnSync(command, [file], { timeout: 3000, stdio: 'ignore' })
        if (launched.status !== 0) return { reportViewerPath: file, reportDisplayError: '无法自动打开 PDF，请手动打开报告路径' }
      }
    }
    return { reportViewerPath: file }
  } catch (error) {
    return { reportDisplayError: error instanceof Error ? error.message : String(error) }
  }
}
