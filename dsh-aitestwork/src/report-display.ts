import { statSync } from 'node:fs'
import { resolve } from 'node:path'

/** Validate a generated PDF reference without opening an OS viewer or browser window. */
export function displayReport(run: { reportPath?: string; result?: string; reportError?: string },
    _kind: string, _root?: string): { reportDisplayError?: string } {
  if (!run.reportPath) return {}
  try {
    const file = resolve(run.reportPath)
    if (!file.toLowerCase().endsWith('.pdf') || !statSync(file, { throwIfNoEntry: false })?.isFile())
      throw new Error('本地 PDF 报告文件不存在')
    return {}
  } catch (error) {
    return { reportDisplayError: error instanceof Error ? error.message : String(error) }
  }
}
