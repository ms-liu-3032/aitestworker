import type { LogEvidence } from './log-assertions.js'
import { chmod, mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'

const require = createRequire(import.meta.url)
const { resolveBrowser, DEFAULT_CONFIG } = require('local-browser-worker') as typeof import('local-browser-worker')

export async function renderReportPdf(html: string, path: string): Promise<void> {
  const found = resolveBrowser(DEFAULT_CONFIG, process.platform)
  if (!found) throw new Error('生成 PDF 需要本机 Chrome 或 Playwright Chromium')
  const browser = await chromium.launch({ executablePath: found.executablePath, headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
    await page.setContent(html, { waitUntil: 'load' })
    await page.evaluate(async () => { await Promise.all(Array.from(document.images).map(image =>
      image.complete ? Promise.resolve() : new Promise<void>(resolve => { image.onload = () => resolve(); image.onerror = () => resolve() }))) })
    await page.pdf({ path, format: 'A4', printBackground: true,
      margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' } })
    await chmod(path, 0o600)
  } finally { await browser.close() }
}

export type LocalReportInput = {
  projectId?: number
  assetId?: number
  caseTitle?: string
  caseNo: string
  versionNo: number
  sessionId: number
  result: string
  durationMs: number
  stepCount: number
  assertionCount: number
  failureStepIndex?: number
  failureReason?: string
  executionState?: 'NOT_STARTED' | 'INTERRUPTED' | 'COMPLETED'
  completedStepCount?: number
  storageStatus: 'RECORDED' | 'EVIDENCE_PENDING' | 'RUN_WRITE_PENDING' | 'LOCAL_ONLY' | 'LOCAL_CAPTURE_INCOMPLETE'
  logEvidence?: LogEvidence[]
  expectedOutcomes?: { id: string; title: string; sourceRef?: string; automation?: string }[]
  assertionResults?: { assertionIndex: number; expectedRef?: string; stepIndex?: number; result: 'PASS' | 'FAIL'; reason?: string }[]
  startedAt: number
}

export type LocalApiReportInput = {
  projectId: number
  assetId: number
  caseNo: string
  caseTitle?: string
  versionNo: number
  requestKey: string
  result: string
  durationMs: number
  failureStepIndex?: number
  failureReason?: string
  storageStatus: 'RECORDED' | 'EVIDENCE_PENDING' | 'RUN_WRITE_PENDING' | 'LOCAL_ONLY'
  evidenceId?: number
  logEvidence?: LogEvidence[]
  expectedOutcomes?: { id: string; title: string; sourceRef?: string; automation?: string }[]
  startedAt: number
  steps: readonly { method: string; path: string; statusCode?: number; durationMs: number; error?: string }[]
  assertions: readonly { stepIndex: number; target: string; path?: string; operator: string; passed: boolean; expectedRef?: string }[]
}

export type SuiteReportItem = { assetId: number; caseNo: string; caseTitle: string; kind: 'UI' | 'API';
  result: string; status: string; runId?: number; sessionId?: number; reportPath?: string; reason?: string }

type ReportImage = { path: string; name: string; size: number; time: number; label: string }

export function executionImageLabel(state: LocalReportInput['executionState'], fallback: string): string {
  return state === 'NOT_STARTED' ? '动作前阻断现场（不是结果证据）'
    : state === 'INTERRUPTED' ? '中断前状态（不是结果证据）'
      : state === 'COMPLETED' ? fallback : '执行进度未知（不是结果证据）'
}

async function imageFile(path: string, name: string, label: string): Promise<ReportImage | undefined> {
  const info = await stat(path).catch(() => null)
  return info?.isFile() && info.size <= 10_000_000 ? { path, name, size: info.size, time: info.mtimeMs, label } : undefined
}

/** Deterministic result image: explicit stop frame, then last screencast frame, then last action screenshot. */
export async function selectAutomationResultImage(sessionDir: string): Promise<ReportImage | undefined> {
  const screenshotDir = join(sessionDir, 'screenshots')
  const screenshotNames = (await readdir(screenshotDir).catch(() => []))
    .filter(name => /\.(png|jpe?g)$/i.test(name))
  const screenshotFiles = (await Promise.all(screenshotNames.map(name =>
    imageFile(join(screenshotDir, name), name, name.startsWith('stop-') ? '结果帧' : '动作末帧'))))
    .filter((item): item is ReportImage => !!item).sort((a, b) => b.time - a.time || b.name.localeCompare(a.name))
  const stop = screenshotFiles.find(item => item.name.startsWith('stop-'))
  if (stop) return stop
  try {
    const manifest = JSON.parse(await readFile(join(sessionDir, 'screencast', 'manifest.json'), 'utf8')) as {
      frames?: { filename?: string }[]
    }
    const filename = [...(manifest.frames || [])].reverse().map(frame => frame.filename)
      .find((value): value is string => typeof value === 'string' && /^\d{6}\.jpg$/.test(value))
    if (filename) {
      const frame = await imageFile(join(sessionDir, 'screencast', 'frames', filename), filename, '录屏末帧')
      if (frame) return frame
    }
  } catch { /* A missing or malformed manifest falls back to the last action frame. */ }
  return screenshotFiles[0]
}

function failureCategory(item: SuiteReportItem): string {
  if (item.result === 'PASS') return '通过'
  if (/配置|必填|规则/.test(item.reason || '')) return '配置或规则前提'
  if (/版本|菜单|路径/.test(item.reason || '')) return '版本差异'
  if (/定位|选择器|元素|超时/.test(item.reason || '')) return '映射或定位问题'
  if (/HTTP 5|浏览器|网络|连接/.test(item.reason || '')) return '环境故障'
  return item.result === 'BLOCKED' || item.result === 'INCOMPLETE' ? '未完成' : '待人工判定'
}

/** One local PDF for the complete fixed asset inventory, with a screenshot for every UI case when captured. */
export async function writeLocalAutomationSuiteReport(root: string, input: { suiteId: string; projectId: number;
  targetCount: number; items: SuiteReportItem[]; environmentRules?: string[]; coverageConclusion: string;
  excluded?: { assetId: number; reason: string }[];
  pendingActions?: { title: string; status: string; nextAction: string }[] }): Promise<string> {
  if (!/^[a-f0-9-]{36}$/.test(input.suiteId)) throw new Error('套件报告编号无效')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const counts = new Map<string, number>()
  for (const item of input.items) counts.set(failureCategory(item), (counts.get(failureCategory(item)) || 0) + 1)
  let screenshots = 0
  const details: string[] = []
  for (const item of input.items) {
    let figure = item.kind === 'API' ? '<p>无界面截图：接口用例没有浏览器页面。</p>' : '<p>本次 UI 运行没有可用截图，证据尚不完整。</p>'
    if (item.kind === 'UI' && item.sessionId) {
      const localSession = join(root, '..', 'aitestwork-local', 'traces', String(item.sessionId))
      const legacySession = join(root, '..', 'aitestwork-capture', 'traces', String(item.sessionId))
      const chosen = await selectAutomationResultImage(localSession) || await selectAutomationResultImage(legacySession)
      if (chosen) {
        const bytes = await readFile(chosen.path)
        const mime = chosen.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
        figure = `<figure><img src="data:${mime};base64,${bytes.toString('base64')}" alt="${escapeHtml(item.caseTitle)} 的运行截图"><figcaption>${item.result === 'PASS' ? '通过现场' : '失败现场'} · ${escapeHtml(chosen.label)} · ${escapeHtml(chosen.name)}</figcaption></figure>`
        screenshots++
      }
    }
    details.push(`<section class="case"><h2>${escapeHtml(item.caseTitle)}</h2><p><strong>${escapeHtml(item.result)}</strong> · ${escapeHtml(failureCategory(item))}</p><p>用例 ${escapeHtml(item.caseNo)} · 资产 #${item.assetId} · 运行 ${item.runId === undefined ? '未回写' : `#${item.runId}`} · 采集 ${item.sessionId === undefined ? '无' : `#${item.sessionId}`}</p><p>结论／备注：${escapeHtml(item.reason || (item.result === 'PASS' ? '已执行映射动作和断言；整轮规则覆盖另行判定。' : '执行未完成，需查看单条报告和原始证据。'))}</p>${figure}<p>单条报告：${escapeHtml(item.reportPath || '未生成')}</p></section>`)
  }
  const executed = input.items.filter(item => item.runId !== undefined || item.sessionId !== undefined).length
  const passed = input.items.filter(item => item.result === 'PASS' && item.status === 'PASS').length
  const rows = [...counts].map(([name, count]) => `<tr><td>${escapeHtml(name)}</td><td>${count}</td></tr>`).join('')
  const rules = input.environmentRules?.length ? input.environmentRules.map((rule, index) =>
    `<tr><td>${index + 1}</td><td>${escapeHtml(rule)}</td></tr>`).join('') : '<tr><td>—</td><td>未提供已确认的环境规则前提；规则类失败须复核后重跑。</td></tr>'
  const excluded = input.excluded?.length ? `<h2>未执行目标</h2><table><tr><th>资产</th><th>原因</th></tr>${input.excluded.map(item => `<tr><td>#${item.assetId}</td><td>${escapeHtml(item.reason)}</td></tr>`).join('')}</table>` : ''
  const actions = input.pendingActions?.length ? `<h2>测试后待处理事项</h2><table><tr><th>事项</th><th>状态</th><th>下一步</th></tr>${input.pendingActions.map(item => `<tr><td>${escapeHtml(item.title)}</td><td>${escapeHtml(item.status)}</td><td>${escapeHtml(item.nextAction)}</td></tr>`).join('')}</table>` : '<h2>测试后待处理事项</h2><p>无。</p>'
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>自动化回归测试报告</title>${reportStyle}<style>.case{break-before:page;break-inside:avoid;padding-top:8px}.case h2{font-size:20px}.case p{overflow-wrap:anywhere}.case figure{max-width:100%;margin:14px 0;break-inside:avoid}.case img{display:block;max-width:100%;max-height:580px;object-fit:contain}.case figcaption{color:#647187}</style></head><body><h1>AITestWork 自动化回归测试报告</h1><p>项目 ${input.projectId} · 套件 ${escapeHtml(input.suiteId)} · 整轮结论 ${escapeHtml(input.coverageConclusion)}</p><div class="summary">${summaryCard('目标数', input.targetCount, `已执行 ${executed} 条`)}${summaryCard('通过数', passed, '单条运行与流程均通过')}${summaryCard('截图数', screenshots, '成功及失败 UI 用例均检查')}${summaryCard('执行覆盖率', input.targetCount ? `${((executed / input.targetCount) * 100).toFixed(1)}%` : '0%', '未执行目标单列')}</div><h2>业务规则前提</h2><table><tr><th>序号</th><th>本次环境的已确认规则</th></tr>${rules}</table><h2>结果归因</h2><table><tr><th>分类</th><th>数量</th></tr>${rows}</table>${excluded}${actions}<h2>待办与限制</h2><p>单条 PASS 不等于整轮规则覆盖 PASS。缺少本地证据、待审核资产、映射数据与环境前提不符的用例必须补齐、审核或修订后重跑；不能把脚本错误直接记为产品缺陷。</p>${details.join('\n')}</body></html>`
  const path = join(root, `suite-${input.suiteId}.pdf`)
  await renderReportPdf(html, path)
  return path
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]!)
}

function logSummary(input: { logEvidence?: LogEvidence[] }): string {
  return input.logEvidence?.length ? `<h2>日志断言</h2><pre>${escapeHtml(JSON.stringify(input.logEvidence, null, 2))}</pre>` : ''
}

function attributionTable(input: { expectedOutcomes?: LocalReportInput['expectedOutcomes'];
  assertionResults?: LocalReportInput['assertionResults']; logEvidence?: LogEvidence[] }): string {
  if (!input.expectedOutcomes?.length) return '<h2>预期归因</h2><p>当前资产尚未声明编号预期条目；本次只能展示聚合断言结果。</p>'
  const rows = input.expectedOutcomes.map(outcome => {
    const main = (input.assertionResults || []).filter(item => item.expectedRef === outcome.id)
    const logs = (input.logEvidence || []).filter(item => item.expectedRef === outcome.id)
    const mainResult = main.length ? (main.every(item => item.result === 'PASS') ? 'PASS'
      : main.some(item => item.result === 'FAIL') ? 'FAIL' : '未执行')
      : outcome.automation === 'MANUAL' ? '人工核验' : outcome.automation === 'NOT_APPLICABLE' ? '不适用' : '缺主断言'
    const logResult = logs.length ? logs.map(item => `${item.ruleId}:${item.result}`).join('；') : '无关联日志（不影响主结论）'
    return `<tr><td>${escapeHtml(outcome.id)}</td><td>${escapeHtml(outcome.title)}</td><td>${escapeHtml(outcome.sourceRef || '未提供')}</td><td>${escapeHtml(mainResult)}</td><td>${escapeHtml(logResult)}</td></tr>`
  }).join('')
  return `<h2>预期归因</h2><table><thead><tr><th>预期条目</th><th>内容</th><th>来源</th><th>主断言</th><th>日志证据</th></tr></thead><tbody>${rows}</tbody></table>`
}

function localTime(value: number): string {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

function storageLabel(status: LocalReportInput['storageStatus'] | LocalApiReportInput['storageStatus']): string {
  return ({ RECORDED: '已回写', EVIDENCE_PENDING: '证据待上传', RUN_WRITE_PENDING: '结果待回写',
    LOCAL_ONLY: '仅保存在本机', LOCAL_CAPTURE_INCOMPLETE: '本机采集未完成' })[status]
}

function summaryCard(label: string, value: unknown, detail: string): string {
  return `<div class="card"><span class="card-label">${escapeHtml(label)}</span><strong class="card-value">${escapeHtml(value)}</strong><span class="card-detail">${escapeHtml(detail)}</span></div>`
}

// HTML is an internal print template; only a PDF is written to disk.
const reportStyle = `<style>
:root{color-scheme:light;--ink:#172033;--muted:#647187;--line:#e4e9f0;--green:#137b56;--red:#b83d50}
*{box-sizing:border-box}body{font:15px/1.55 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:1180px;margin:0 auto;padding:30px 24px 55px;color:var(--ink);background:#f3f5fa}
h1{margin:0;padding:34px 36px 12px;border-radius:22px 22px 0 0;background:linear-gradient(115deg,#172450,#303f85 65%,#5864a5);color:white;font-size:clamp(24px,3vw,32px);line-height:1.3;box-shadow:0 12px 34px #1c286622}
h1+p{margin:0 0 20px;padding:0 36px 28px;border-radius:0 0 22px 22px;background:linear-gradient(115deg,#172450,#303f85 65%,#5864a5);color:white;box-shadow:0 12px 34px #1c286622}
h1+p strong{display:inline-block;border-radius:100px;padding:6px 12px;margin-top:4px;background:#ffffff28;border:1px solid #ffffff48}
h1+p.pass strong{background:#dff8eb;color:var(--green);border-color:#c9efd9}h1+p.fail strong{background:#ffe6e9;color:var(--red);border-color:#ffd2d9}
h2{font-size:18px;line-height:1.3;margin:26px 0 14px}.summary{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.card{border:1px solid var(--line);border-radius:16px;padding:18px 20px;background:white;box-shadow:0 3px 12px #1f2b4809;min-height:105px;overflow-wrap:anywhere}
.card-label{display:block;color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.03em}.card-value{display:block;margin:6px 0 2px;font-size:21px;font-weight:750;line-height:1.3}.card-detail{display:block;color:var(--muted);font-size:13px}
.pass{color:var(--green)}.fail{color:var(--red)}body>p:not(:first-of-type){background:#fff;border-left:4px solid var(--red);padding:15px 18px;border-radius:9px;overflow-wrap:anywhere}
.gallery{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}.gallery figure{margin:0;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:white;box-shadow:0 3px 12px #1f2b4809}
.gallery img{display:block;width:100%;height:190px;object-fit:contain;background:#edf1f7}.gallery figcaption{display:block;padding:10px 13px;color:#43506a;font-size:13px;overflow-wrap:anywhere}
table{width:100%;border-collapse:collapse;background:white;border:1px solid var(--line);border-radius:14px;overflow:hidden;box-shadow:0 3px 12px #1f2b4809}th,td{border-bottom:1px solid var(--line);padding:11px 13px;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#f8f9fc;color:var(--muted);font-size:12px}tr:last-child td{border-bottom:0}
pre{max-height:350px;overflow:auto;background:white;border:1px solid var(--line);padding:16px;border-radius:14px;white-space:pre-wrap;overflow-wrap:anywhere}small{display:block;color:var(--muted);line-height:1.6;margin-top:24px}h2 small{display:inline;margin:0 0 0 12px;font-size:12px;font-weight:400}
@media(max-width:900px){.summary{grid-template-columns:repeat(2,minmax(0,1fr))}.gallery{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:600px){body{padding:12px}.summary{gap:8px}.card{padding:13px}.gallery{grid-template-columns:1fr}h1{padding:24px 22px 10px}h1+p{padding:0 22px 22px}table{display:block;overflow-x:auto}}
@media print{body{background:white;max-width:none;padding:0}.card,.gallery figure,table{box-shadow:none;break-inside:avoid}h1,h1+p{print-color-adjust:exact}}
</style>`

/** A standalone local HTML report. Screenshots are embedded so moving the file does not break them. */
export async function writeLocalAutomationReport(captureRoot: string, input: LocalReportInput): Promise<string> {
  const sessionDir = join(captureRoot, 'traces', String(input.sessionId))
  const screenshotDir = join(sessionDir, 'screenshots')
  await mkdir(sessionDir, { recursive: true, mode: 0o700 })
  const files = await readdir(screenshotDir).catch(() => [])
  const images = (await Promise.all(files.filter(name => /\.(png|jpe?g)$/i.test(name)).map(async name => {
    const path = join(screenshotDir, name)
    const info = await stat(path).catch(() => null)
    return info?.isFile() ? { name, path, size: info.size, time: info.mtimeMs } : null
  }))).filter((item): item is { name: string; path: string; size: number; time: number } => item !== null)
    .sort((a, b) => a.time - b.time || a.name.localeCompare(b.name))
  const samples = images.length <= 12 ? images : Array.from({ length: 12 }, (_item, index) =>
    images[Math.round(index * (images.length - 1) / 11)])
  const resultImage = await selectAutomationResultImage(sessionDir)
  let embeddedBytes = 0
  const figures: string[] = []
  if (resultImage) {
    const data = await readFile(resultImage.path)
    embeddedBytes += data.length
    const mime = resultImage.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
    const label = executionImageLabel(input.executionState, resultImage.label)
    figures.push(`<figure><img src="data:${mime};base64,${data.toString('base64')}" alt="执行现场截图"><figcaption>${escapeHtml(label)} · ${escapeHtml(resultImage.name)}</figcaption></figure>`)
  }
  for (const item of samples) {
    if (item.path === resultImage?.path) continue
    if (item.size > 5_000_000 || embeddedBytes + item.size > 25_000_000) continue
    const data = await readFile(item.path)
    embeddedBytes += data.length
    const mime = item.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'
    const src = `data:${mime};base64,${data.toString('base64')}`
    figures.push(`<figure><img src="${src}" alt="测试截图 ${escapeHtml(item.name)}"><figcaption>${escapeHtml(item.name)}</figcaption></figure>`)
  }
  const verdict = input.result === 'PASS' ? '单条用例通过（整轮规则覆盖另行判定）' : '单条用例未通过'
  const failure = input.failureReason ? `<p><strong>失败原因：</strong>${escapeHtml(input.failureReason.slice(0, 1000))}</p>` : ''
  const failedStep = input.failureStepIndex === undefined ? '无' : String(input.failureStepIndex + 1)
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${input.storageStatus.startsWith('LOCAL_') ? '本地' : 'AITestWork'} 测试报告 ${escapeHtml(input.caseNo)}</title>${reportStyle}</head><body>
<h1>${input.storageStatus.startsWith('LOCAL_') ? '本地 UI 自动化测试报告' : 'AITestWork UI 自动化测试报告'}</h1><p class="${input.result === 'PASS' ? 'pass' : 'fail'}"><strong>${verdict}</strong> · ${escapeHtml(input.result)}</p>
<div class="summary">${summaryCard('测试用例', input.caseTitle || input.caseNo, input.projectId === undefined ? `本地用例 · v${input.versionNo}` : `项目 ${input.projectId} · 资产 ${input.assetId} · v${input.versionNo}`)}${summaryCard('执行耗时', `${(input.durationMs / 1000).toFixed(2)} 秒`, `${input.stepCount} 个步骤 · 已完成 ${input.completedStepCount ?? 0} 个 · ${input.assertionCount} 个断言 · 失败步骤 ${failedStep}`)}${summaryCard('执行进度', input.executionState === 'NOT_STARTED' ? '动作未开始' : input.executionState === 'INTERRUPTED' ? '执行中断' : input.executionState === 'COMPLETED' ? '动作已完成' : '执行进度未知', `开始时间 ${localTime(input.startedAt)} · 采集会话 ${input.sessionId}`)}${summaryCard(input.storageStatus.startsWith('LOCAL_') ? '保存状态' : '回写状态', storageLabel(input.storageStatus), `原始截图 ${images.length} 张 · 展示 ${figures.length} 张`)}</div>
${failure}${attributionTable(input)}<h2>运行截图 <small>按采集时间排序 · ${figures.length}/${images.length} 张</small></h2>${figures.length ? `<div class="gallery">${figures.join('\n')}</div>` : '<p>本次采集没有可嵌入的截图；请检查本地采集目录。</p>'}
<small>${input.storageStatus.startsWith('LOCAL_') ? '报告和 Playwright 原始证据仅保存在本机；后台仅接收运行结果与文件摘要。' : '报告和截图保存在本机；运行结果摘要回写状态以实际接口结果为准。'}</small>${logSummary(input)}</body></html>`
  const path = join(sessionDir, 'report.pdf')
  await renderReportPdf(html, path)
  return path
}

/** API runs have no browser screenshots; their local report contains only redacted evidence summaries. */
export async function writeLocalApiAutomationReport(captureRoot: string, input: LocalApiReportInput): Promise<string> {
  if (!/^[0-9a-f-]{36}$/i.test(input.requestKey)) throw new Error('报告运行编号无效')
  const reportDir = join(captureRoot, 'reports', 'api', String(input.projectId), String(input.assetId))
  await mkdir(reportDir, { recursive: true, mode: 0o700 })
  const stepRows = input.steps.map((step, index) => `<tr><td>${index + 1}</td><td>${escapeHtml(step.method)}</td><td>${escapeHtml(step.path)}</td><td>${step.statusCode ?? '—'}</td><td>${step.durationMs} ms</td><td>${escapeHtml(step.error || '—')}</td></tr>`).join('\n')
  const assertionRows = input.assertions.map(check => `<tr><td>${check.stepIndex + 1}</td><td>${escapeHtml(check.target)}</td><td>${escapeHtml(check.path || '—')}</td><td>${escapeHtml(check.operator)}</td><td class="${check.passed ? 'pass' : 'fail'}">${check.passed ? '通过' : '未通过'}</td></tr>`).join('\n')
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AITestWork 接口自动化测试报告 ${escapeHtml(input.caseNo)}</title>${reportStyle}</head><body>
<h1>AITestWork 接口自动化测试报告</h1><p class="${input.result === 'PASS' ? 'pass' : 'fail'}"><strong>${input.result === 'PASS' ? '通过' : '未通过'}</strong> · ${escapeHtml(input.result)}</p>
<div class="summary">${summaryCard('测试用例', input.caseTitle || input.caseNo, `${input.caseNo} · 项目 ${input.projectId} · 资产 ${input.assetId} · v${input.versionNo}`)}${summaryCard('执行耗时', `${(input.durationMs / 1000).toFixed(2)} 秒`, `${input.steps.length} 个请求步骤 · ${input.assertions.length} 个断言`)}${summaryCard('开始时间', localTime(input.startedAt), input.failureStepIndex === undefined ? '无失败步骤' : `失败步骤 ${input.failureStepIndex + 1}`)}${summaryCard('回写状态', storageLabel(input.storageStatus), `接口证据 ${input.evidenceId === undefined ? '待回写' : `#${input.evidenceId}`} · 无浏览器截图`)}</div>
${input.failureReason ? `<p><strong>失败原因：</strong>${escapeHtml(input.failureReason.slice(0, 1000))}</p>` : ''}${attributionTable({ expectedOutcomes: input.expectedOutcomes,
  assertionResults: input.assertions.map((item, assertionIndex) => ({ assertionIndex, expectedRef: item.expectedRef,
    stepIndex: item.stepIndex, result: item.passed ? 'PASS' : 'FAIL' })), logEvidence: input.logEvidence })}
<h2>请求步骤</h2><table><thead><tr><th>步骤</th><th>方法</th><th>路径模板</th><th>状态码</th><th>耗时</th><th>错误</th></tr></thead><tbody>${stepRows}</tbody></table>
<h2>断言结果</h2><table><thead><tr><th>步骤</th><th>目标</th><th>字段路径</th><th>判断</th><th>结果</th></tr></thead><tbody>${assertionRows || '<tr><td colspan="5">无已执行断言</td></tr>'}</tbody></table>
<small>报告仅保存在本机，不包含认证值、请求体或响应正文。接口运行没有浏览器截图；AITestWork 回写状态以实际接口结果为准。</small>${logSummary(input)}</body></html>`
  const path = join(reportDir, `${input.requestKey}.pdf`)
  await renderReportPdf(html, path)
  return path
}
