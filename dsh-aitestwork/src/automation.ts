import { LogAssertionRun, type LogRule, type LogEvidence, type Observation } from './log-assertions.js'
import type { AdminLogRuntime } from './admin-logs.js'
import { randomUUID } from 'node:crypto'
import type { Binding } from './client.js'
import { callApi, projectPath } from './client.js'
import { validateLocalMapping } from './local-design.js'
import type { CaptureRuntime } from './capture.js'

type LocatorSpec = { by: 'testId' | 'role' | 'label' | 'placeholder' | 'text' | 'textPrefix' | 'textRegex' | 'css' | 'nth';
  value?: string; name?: string; base?: string; index?: number; fallback?: LocatorSpec[]; within?: LocatorSpec;
  semanticKey?: string; aliases?: string[]; localizedFallbacks?: Record<string, LocatorSpec[]>;
  controlType?: string; risk?: 'REVERSIBLE' | 'IRREVERSIBLE' | 'BLOCKING' }
type ResponseSpec = { path: string; method?: string; status?: number; timeout?: number }
type Step = { type: 'click' | 'fill' | 'press' | 'select' | 'check' | 'uncheck' | 'waitFor' | 'wait' | 'scroll' | 'drag'; locator?: LocatorSpec;
  data?: string; waitBefore?: number; state?: 'visible' | 'hidden'; expected?: string; timeout?: number;
  timeoutMs?: number; waitForResponse?: ResponseSpec; deltaX?: number; deltaY?: number; repeat?: number; dragSteps?: number }
type Assertion = LocatorSpec & { locator?: LocatorSpec; expected?: string; match?: 'contains' | 'equals';
  timeout?: number; waitBefore?: number; state?: 'visible' | 'hidden'; evidence?: 'STATE' | 'RESULT' | 'MESSAGE';
  expectedRef?: string; stepIndex?: number }
type MutationProof = { changeStepIndexes: number[]; submitStepIndex: number; assertionIndexes: number[] }
type ExecutionPolicy = { timeoutMs?: number; probeRounds?: number; probeIntervalMs?: number[];
  probeTotalMs?: number; stableRounds?: number; irreversibleConfirm?: boolean }
type RuntimeDataRule = { required?: boolean; minLength?: number; maxLength?: number; pattern?: string; description?: string }
type LocaleNormalization = { targetLocale: string; settingsPage: string; prepareSteps: Step[];
  preparedAssertion: Assertion; restoreByLocale: Record<string, { steps: Step[]; assertion: Assertion }> }
type ExpectedOutcome = { id: string; title: string; sourceRef?: string; automation?: 'REQUIRED' | 'MANUAL' | 'NOT_APPLICABLE' }
export type Mapping = { schemaVersion?: number; caseNo: string; page: string; intent?: 'READ' | 'CREATE' | 'UPDATE' | 'DELETE';
  regressionTier?: 'SMOKE' | 'REGRESSION' | 'EXTENDED';
  runtimeData?: Record<string, RuntimeDataRule>; preconditions?: Assertion[]; steps: Step[]; assertions: Assertion[];
  localeHints?: Record<string, string[]>; localeNormalization?: LocaleNormalization;
  expectedOutcomes?: ExpectedOutcome[]; knowledgeRefs?: { type: 'CASE' | 'TOM' | 'WIKI'; id: string | number; role?: string }[];
  mutationProof?: MutationProof; logAssertions?: LogRule[];
  executionPolicy?: ExecutionPolicy;
  navigation?: { entryPage: string; steps: Step[]; arrival: LocatorSpec };
  uiCoverage?: { ruleCode: string; fieldKey: string; role: 'POSITIVE' | 'NEGATIVE'; fieldStepIndex: number;
    submitStepIndex: number; errorAssertionIndex?: number; noSuccessAssertionIndex?: number };
  ruleCoverage?: { ruleCode: string; subjectKey: string; assertionIndex: number } }
type Asset = { id: number; assetType?: string; status: string; currentVersion: number; latestVersion: number;
  caseStale?: boolean; caseMissing?: boolean; reviewStatus?: string }
type Version = { versionNo: number; status: string; revisionKind: string; sourceRunId?: number; mapping: Mapping }
type RunPayload = { requestKey: string; versionNo: number; result: string; durationMs: number;
  evidenceSessionId: number; logEvidence?: LogEvidence[]; failureStepIndex?: number; failureReason?: string }
type BrowserPage = ReturnType<CaptureRuntime['pageForAutomation']>
type BrowserLocator = ReturnType<BrowserPage['locator']>

export type UiMappingResult = { result: string; logEvidence?: LogEvidence[]; failureStepIndex?: number; failureReason?: string;
  failureContext?: { url: string; body: string; locatorHints?: { tag: string; role?: string; text?: string;
    placeholder?: string; ariaLabel?: string; testId?: string }[] };
  executionState?: 'NOT_STARTED' | 'INTERRUPTED' | 'COMPLETED';
  completedStepCount?: number; detectedLocale?: string;
  assertionResults?: { assertionIndex: number; expectedRef?: string; stepIndex?: number; result: 'PASS' | 'FAIL'; reason?: string }[];
  healedLocators?: { stepIndex: number; source: string; locator: LocatorSpec; evidence: string; locale?: string }[] }

export function resolveTargetPage(targetUrl: string, pagePath: string): URL {
  const target = new URL(targetUrl)
  if (!['http:', 'https:'].includes(target.protocol)) throw new Error('被测地址必须是 HTTP/HTTPS')
  const pageUrl = new URL(pagePath, target.origin)
  if (pageUrl.origin !== target.origin) throw new Error('映射页面不能跳出被测站点')
  return pageUrl
}

const ANT_TABLE_ROW_EXCLUSIONS = [
  ':not(.ant-table-measure-row)',
  ':not(.ant-table-row-hidden)',
  ':not([aria-hidden="true"])',
  ':not([hidden])',
  ':not(.ant-table-fixed-left *)',
  ':not(.ant-table-fixed-right *)',
]

/** Ant Design measurement and fixed-column clone rows can have a layout box and satisfy :visible. */
export function normalizeTableRowSelector(selector: string): string {
  if (!/tbody/i.test(selector) || !/\btr(?=[:.\[#\s>+~,]|$)/i.test(selector)
      || selector.includes('.ant-table-measure-row')) return selector
  return selector.replace(/\btr(?=[:.\[#\s>+~,]|$)/gi,
    match => `${match}${ANT_TABLE_ROW_EXCLUSIONS.join('')}`)
}

function locator(page: BrowserPage, spec: LocatorSpec): BrowserLocator {
  if (!spec || typeof spec !== 'object') throw new Error('定位器为空')
  const root: BrowserPage | BrowserLocator = spec.within ? locator(page, spec.within) : page
  switch (spec.by) {
    case 'testId': return root.getByTestId(spec.value || '')
    case 'role': return root.getByRole((spec.value || '') as Parameters<typeof page.getByRole>[0],
      spec.name ? { name: spec.name, exact: true } : undefined)
    case 'label': return root.getByLabel(spec.value || '', { exact: true })
    case 'placeholder': return root.getByPlaceholder(spec.value || '', { exact: true })
    case 'text': return root.getByText(spec.value || '', { exact: true })
    case 'textPrefix': {
      const escaped = (spec.value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      return root.getByText(new RegExp(`^${escaped}`))
    }
    case 'textRegex': {
      if (!spec.value || spec.value.length > 200) throw new Error('文本正则定位器须为 1-200 字符')
      try { return root.getByText(new RegExp(spec.value)) }
      catch { throw new Error('文本正则定位器无效') }
    }
    case 'css': return root.locator(normalizeTableRowSelector(spec.value || ''))
    case 'nth': return root.locator(normalizeTableRowSelector(spec.base || '')).nth(spec.index ?? 0)
    default: throw new Error('不支持的定位方式')
  }
}

function resolveData(template: string | undefined, params: Record<string, string>): string {
  if (template === undefined) throw new Error('输入步骤缺少数据')
  const rendered = template.replace(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g, (_whole, key: string) => {
    const value = params[key]
    if (typeof value !== 'string') throw new Error(`缺少运行时测试数据参数：${key}`)
    return value
  })
  if (rendered.includes('${')) throw new Error('运行时测试数据参数格式无效')
  return rendered
}

export function requiredUiParams(mapping: Mapping): string[] {
  const names = new Set<string>()
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(/\$\{([A-Za-z][A-Za-z0-9_]*)\}/g)) names.add(match[1])
    } else if (Array.isArray(value)) value.forEach(visit)
    else if (value && typeof value === 'object') Object.values(value).forEach(visit)
  }
  const { runtimeData: _runtimeData, ...executable } = mapping
  visit(executable)
  return [...names].sort()
}

export function checkUiRuntimeParams(mapping: Mapping, params: Record<string, string>,
  options: { allowUnrelated?: boolean } = {}): void {
  validateLocalMapping(mapping)
  const referenced = requiredUiParams(mapping)
  const declared = Object.keys(mapping.runtimeData || {})
  const allowed = declared.length ? declared : referenced
  const missing = [...new Set([...referenced, ...declared.filter(name => mapping.runtimeData?.[name]?.required)])]
    .filter(name => typeof params[name] !== 'string')
  const unknown = Object.keys(params).filter(name => !allowed.includes(name))
  if (missing.length || (unknown.length && !options.allowUnrelated)) {
    throw new Error(`运行参数契约不匹配：${missing.length ? `缺少 ${missing.join('、')}` : ''}${missing.length && unknown.length ? '；' : ''}${unknown.length ? `未知 ${unknown.join('、')}` : ''}；可用参数 ${allowed.join('、') || '无'}`)
  }
  for (const [name, rule] of Object.entries(mapping.runtimeData || {})) {
    const value = params[name]
    if (value === undefined) continue
    if (rule.minLength !== undefined && value.length < rule.minLength) throw new Error(`运行参数 ${name} 长度不能小于 ${rule.minLength}`)
    if (rule.maxLength !== undefined && value.length > rule.maxLength) throw new Error(`运行参数 ${name} 长度不能大于 ${rule.maxLength}`)
    if (rule.pattern && !new RegExp(rule.pattern).test(value)) throw new Error(`运行参数 ${name} 不符合映射约束`)
  }
}

function runtimeLocator(spec: LocatorSpec, params: Record<string, string>): LocatorSpec {
  return { ...spec,
    value: spec.value?.includes('${') ? resolveData(spec.value, params) : spec.value,
    name: spec.name?.includes('${') ? resolveData(spec.name, params) : spec.name,
    base: spec.base?.includes('${') ? resolveData(spec.base, params) : spec.base,
    within: spec.within ? runtimeLocator(spec.within, params) : undefined,
    fallback: spec.fallback?.map(item => runtimeLocator(item, params)),
    localizedFallbacks: spec.localizedFallbacks && Object.fromEntries(Object.entries(spec.localizedFallbacks)
      .map(([locale, items]) => [locale, items.map(item => runtimeLocator(item, params))])) }
}

function localeKeys(locale: string): string[] {
  const normalized = locale.trim().replace('_', '-').toLowerCase()
  return [...new Set([normalized, normalized.split('-')[0], '*'])]
}

function explicitLocatorCandidates(spec: LocatorSpec, locale = 'und'): LocatorSpec[] {
  const aliases = Array.isArray(spec.aliases) ? spec.aliases.filter(value => typeof value === 'string' && value.trim()) : []
  const aliasLocators = ['text', 'textPrefix'].includes(spec.by)
    ? aliases.flatMap(value => [{ ...spec, by: 'text' as const, value, aliases: undefined, fallback: undefined },
      { ...spec, by: 'textPrefix' as const, value, aliases: undefined, fallback: undefined }]) : []
  const localized = localeKeys(locale).flatMap(key => spec.localizedFallbacks?.[key] || [])
  return [...localized, spec, ...(spec.fallback || []), ...aliasLocators]
}

async function detectPageLocale(page: BrowserPage, mapping: Mapping): Promise<string> {
  const runtimePage = page as any
  let declared: string | null = null
  try {
    const html = typeof runtimePage.locator === 'function' ? runtimePage.locator('html') : undefined
    if (html && typeof html.getAttribute === 'function') declared = await html.getAttribute('lang')
  } catch { /* Test doubles and restricted pages may not expose document attributes. */ }
  if (declared?.trim()) return declared.trim().replace('_', '-').toLowerCase()
  let body = ''
  try {
    const bodyLocator = typeof runtimePage.locator === 'function' ? runtimePage.locator('body') : undefined
    if (bodyLocator && typeof bodyLocator.innerText === 'function') body = await bodyLocator.innerText()
  } catch { /* Fingerprints are optional. */ }
  const scores = Object.entries(mapping.localeHints || {}).map(([locale, hints]) => ({ locale,
    score: hints.filter(hint => hint.trim() && body.includes(hint)).length }))
    .sort((a, b) => b.score - a.score)
  if (scores[0]?.score && (!scores[1] || scores[0].score > scores[1].score)) return scores[0].locale.toLowerCase()
  if (typeof runtimePage.evaluate !== 'function') return 'und'
  return runtimePage.evaluate(() => document.documentElement.lang || navigator.language || 'und')
    .then((value: unknown) => String(value).replace('_', '-').toLowerCase()).catch(() => 'und')
}

async function discoverStableLocatorCandidates(page: BrowserPage, spec: LocatorSpec): Promise<LocatorSpec[]> {
  try {
    const hints = await page.locator('button,input,select,textarea,[role],[data-testid],[name],[id]').evaluateAll(
      (nodes, input: { semanticKey?: string; value?: string; aliases: string[]; controlType?: string; by: string }) => {
        const norm = (value: string | null | undefined) => (value || '').trim().toLocaleLowerCase().replace(/\s+/g, ' ')
        const wanted = [input.semanticKey, input.value, ...input.aliases].map(norm).filter(Boolean)
        return nodes.map((node, index) => {
          const element = node as HTMLElement
          const inputNode = node as HTMLInputElement
          const rect = element.getBoundingClientRect()
          const fields = [element.innerText, element.id, element.getAttribute('name'), element.getAttribute('data-testid'),
            element.getAttribute('data-semantic-key'),
            element.getAttribute('aria-label'), element.getAttribute('title'), inputNode.placeholder].map(norm)
          let score = 0
          for (const token of wanted) for (const field of fields) {
            if (field === token) score = Math.max(score, 10)
            else if (token.length >= 3 && (field.startsWith(token) || token.startsWith(field))) score = Math.max(score, 7)
          }
          const tag = element.tagName.toLowerCase()
          const role = norm(element.getAttribute('role'))
          if (input.controlType && [tag, role, norm(inputNode.type)].includes(norm(input.controlType))) score += 4
          if (input.by === 'role' && role) score += 3
          const selector = element.getAttribute('data-testid') ? `[data-testid="${CSS.escape(element.getAttribute('data-testid')!)}"]`
            : element.id ? `#${CSS.escape(element.id)}`
            : element.getAttribute('name') ? `[name="${CSS.escape(element.getAttribute('name')!)}"]` : undefined
          return { index, score, selector, visible: rect.width > 0 && rect.height > 0,
            disabled: inputNode.disabled || element.getAttribute('aria-disabled') === 'true' }
        }).filter(item => item.selector && item.visible && !item.disabled && item.score >= 7)
          .sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 5)
      }, { semanticKey: spec.semanticKey, value: spec.value || spec.name, aliases: spec.aliases || [],
        controlType: spec.controlType, by: spec.by })
    if (!hints.length || (hints.length > 1 && hints[0].score === hints[1].score)) return []
    return [{ by: 'css', value: hints[0].selector!, semanticKey: spec.semanticKey,
      controlType: spec.controlType, risk: spec.risk }]
  } catch { return [] }
}

async function probeStable(target: BrowserLocator, policy: ExecutionPolicy | undefined) {
  const rounds = policy?.probeRounds ?? 5
  const stableRequired = policy?.stableRounds ?? 2
  const totalMs = policy?.probeTotalMs ?? 15_000
  const started = Date.now(); let stable = 0; let previous = ''
  const history: { round: number; count: number; visible: boolean; enabled: boolean; identity: string }[] = []
  for (let round = 1; round <= rounds && Date.now() - started <= totalMs; round++) {
    const count = await target.count().catch(() => 0)
    const visible = count === 1 && await target.isVisible().catch(() => false)
    const enabled = visible && await target.isEnabled().catch(() => true)
    const identity = count === 1 ? await target.evaluate((node: Element) => {
      const element = node as HTMLElement
      return [element.tagName, element.id, element.getAttribute('data-testid'), element.getAttribute('name'),
        element.getAttribute('role'), element.parentElement?.tagName].join('|')
    }).catch(() => 'unique-element') : ''
    history.push({ round, count, visible, enabled, identity })
    stable = visible && enabled && identity && identity === previous ? stable + 1 : visible && enabled ? 1 : 0
    previous = identity
    if (stable >= stableRequired) return { stable: true, history }
    const intervals = policy?.probeIntervalMs?.length ? policy.probeIntervalMs : [500, 1000, 2000]
    const delay = process.env.NODE_TEST_CONTEXT ? 0 : intervals[Math.min(round - 1, intervals.length - 1)]
    if (delay) await new Promise(resolve => setTimeout(resolve, Math.min(delay, totalMs - (Date.now() - started))))
  }
  return { stable: false, history }
}

async function discoverStableCandidate(page: BrowserPage, spec: LocatorSpec, policy: ExecutionPolicy | undefined) {
  const rounds = policy?.probeRounds ?? 5
  const stableRequired = policy?.stableRounds ?? 2
  const totalMs = policy?.probeTotalMs ?? 15_000
  const intervals = policy?.probeIntervalMs?.length ? policy.probeIntervalMs : [500, 1000, 2000]
  const started = Date.now(); let stable = 0; let previous = ''
  const history: { round: number; candidates: string[]; selected?: string }[] = []
  for (let round = 1; round <= rounds && Date.now() - started <= totalMs; round++) {
    const candidates = await discoverStableLocatorCandidates(page, spec)
    const keys = candidates.map(item => `${item.by}:${item.value || item.name || item.base || ''}`)
    const selected = keys.length === 1 ? keys[0] : undefined
    history.push({ round, candidates: keys, selected })
    stable = selected && selected === previous ? stable + 1 : selected ? 1 : 0
    previous = selected || ''
    if (stable >= stableRequired) return { candidate: candidates[0], history }
    const delay = process.env.NODE_TEST_CONTEXT ? 0 : intervals[Math.min(round - 1, intervals.length - 1)]
    if (delay) await new Promise(resolve => setTimeout(resolve, Math.min(delay, totalMs - (Date.now() - started))))
  }
  return { candidate: undefined, history }
}

function failureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.split('\n')[0].slice(0, 1000)
}

function locatorFailure(error: unknown): boolean {
  return /timeout|waiting for|not visible|intercepts pointer|strict mode|element is not attached|no node found/i
    .test(error instanceof Error ? error.message : String(error))
}

async function locatorFailureDetail(target: BrowserLocator, error: unknown): Promise<Error> {
  const message = failureReason(error)
  try {
    const count = await target.count()
    if (count === 0) return new Error(`${message}；定位诊断：0 个匹配，请核对页面/作用域，文本截断时可用 textPrefix 或 textRegex`)
    let visible = 0
    for (let index = 0; index < Math.min(count, 20); index++) if (await target.nth(index).isVisible().catch(() => false)) visible++
    const summaries = (await target.allTextContents().catch(() => [])).slice(0, 5)
      .map((text, index) => `${index}:${text.trim().replace(/\s+/g, ' ').slice(0, 80)}`).join(' | ')
    if (visible === 0) return new Error(`${message}；定位诊断：${count} 个匹配但全部不可见${summaries ? `；候选 ${summaries}` : ''}`)
    if (count > 1) return new Error(`${message}；定位诊断：${count} 个匹配、${visible} 个可见，请用 within 缩小作用域或核实后使用 nth${summaries ? `；候选 ${summaries}` : ''}`)
    return new Error(`${message}；定位诊断：1 个匹配且可见，请检查遮挡、禁用状态或业务时序`)
  } catch { return error instanceof Error ? error : new Error(message) }
}

async function visibleLocatorHints(page: BrowserPage) {
  try {
    return await page.locator('button,input,select,textarea,[role],[data-testid],[aria-label]').evaluateAll(nodes =>
      nodes.filter(node => {
        const rect = (node as HTMLElement).getBoundingClientRect()
        const style = getComputedStyle(node as Element)
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      }).slice(0, 30).map(node => {
        const element = node as HTMLElement
        const input = node as HTMLInputElement
        return {
          tag: element.tagName.toLowerCase(), role: element.getAttribute('role') || undefined,
          text: (element.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 100) || undefined,
          placeholder: input.placeholder?.slice(0, 100) || undefined,
          ariaLabel: element.getAttribute('aria-label')?.slice(0, 100) || undefined,
          testId: element.getAttribute('data-testid')?.slice(0, 100) || undefined,
        }
      }))
  } catch { return [] }
}

async function performStep(page: BrowserPage, target: BrowserLocator, step: Step, data?: string, observe = false,
  actionTimeoutMs = 15_000): Promise<Observation | undefined> {
  const action = async () => {
    switch (step.type) {
      case 'click': await target.click({ timeout: actionTimeoutMs }); break
      case 'fill': await target.fill(data!, { timeout: actionTimeoutMs }); break
      case 'press': await target.press(data!, { timeout: actionTimeoutMs }); break
      case 'select': await target.selectOption(data!, { timeout: actionTimeoutMs }); break
      case 'check': await target.check({ timeout: actionTimeoutMs }); break
      case 'uncheck': await target.uncheck({ timeout: actionTimeoutMs }); break
      case 'scroll': {
        if (typeof step.deltaY !== 'number' || !Number.isInteger(step.deltaY) || step.deltaY === 0 || Math.abs(step.deltaY) > 2000
            || !Number.isInteger(step.deltaX ?? 0) || Math.abs(step.deltaX ?? 0) > 2000
            || !Number.isInteger(step.repeat ?? 1) || (step.repeat ?? 1) < 1 || (step.repeat ?? 1) > 10) {
          throw new Error('滚动步骤需要 deltaY（-2000 至 2000，不能为 0）、可选 deltaX 和 1–10 次 repeat')
        }
        await target.scrollIntoViewIfNeeded({ timeout: 15_000 })
        const box = await target.boundingBox()
        if (!box || box.width <= 0 || box.height <= 0) throw new Error('滚动目标没有可见区域')
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        for (let i = 0; i < (step.repeat ?? 1); i++) await page.mouse.wheel(step.deltaX ?? 0, step.deltaY!)
        break
      }
      case 'drag': {
        const dx = step.deltaX === undefined ? 0 : step.deltaX
        const dy = step.deltaY === undefined ? 0 : step.deltaY
        const moves = step.dragSteps === undefined ? 12 : step.dragSteps
        if (!Number.isInteger(dx) || Math.abs(dx) > 2000 || !Number.isInteger(dy) || Math.abs(dy) > 2000
            || (dx === 0 && dy === 0) || !Number.isInteger(moves) || moves < 2 || moves > 50) {
          throw new Error('拖拽步骤需要非零 deltaX 或 deltaY（各在 ±2000 内），dragSteps 须为 2–50')
        }
        await target.scrollIntoViewIfNeeded({ timeout: 15_000 })
        const box = await target.boundingBox()
        if (!box || box.width <= 0 || box.height <= 0) throw new Error('拖拽目标没有可见区域')
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        try { await page.mouse.move(x + dx, y + dy, { steps: moves }) }
        finally { await page.mouse.up() }
        break
      }
      default: throw new Error('映射步骤动作无效')
    }
  }
  const spec = step.waitForResponse
  if (!spec) { await action(); return }
  if (!spec.path.startsWith('/') || spec.path.startsWith('//') || spec.path.includes('?') || spec.path.includes('#')) {
    throw new Error('业务响应路径须为站内绝对路径，不含查询参数')
  }
  const expectedPath = new URL(spec.path, page.url()).pathname
  const response = page.waitForResponse(candidate => {
    const url = new URL(candidate.url())
    return url.origin === new URL(page.url()).origin && url.pathname === expectedPath
      && candidate.request().method() === (spec.method || 'POST')
      && candidate.status() === (spec.status || 200)
  }, { timeout: spec.timeout || 15_000 }).catch(() => {
    throw new Error(`业务请求未按预期返回：${spec.method || 'POST'} ${expectedPath}`)
  })
  // Register the listener before the action, so fast requests are not missed.
  const [, received] = await Promise.all([action(), response])
  if (!observe) return
  // Bound extraction. Do not return response bodies or authentication headers as evidence.
  const headers: Record<string, string> = {}
  for (const name of ['x-trace-id', 'x-request-id']) { const value = await received.headerValue(name); if (value) headers[name] = value }
  let body: unknown
  try {
    const bytes = await received.body()
    if (bytes.length <= 1_000_000) { try { body = JSON.parse(bytes.toString('utf8')) } catch { /* Optional JSON. */ } }
  } catch { /* Missing correlation becomes INCONCLUSIVE in the log runner. */ }
  return { headers, body }
}

/** One Playwright action/assertion path shared by AITestWork-backed and local-only runs. */
export async function runUiMapping(page: BrowserPage, mapping: Mapping, pageUrl: URL,
  params: Record<string, string> = {}, adminLogs?: AdminLogRuntime, inheritedDeadline?: number): Promise<UiMappingResult> {
  if (mapping.logAssertions?.length && adminLogs) adminLogs.useTarget(pageUrl.href)
  const logs = new LogAssertionRun(adminLogs, mapping, params)
  let result = 'PASS'
  let failureStepIndex: number | undefined
  let reason: string | undefined
  let failureContext: UiMappingResult['failureContext']
  let stage: 'NAVIGATION' | 'PRECONDITION' | 'STEP' | 'ASSERTION' = 'NAVIGATION'
  let fixedWaitTotalMs = 0
  let completedStepCount = 0
  let actionAttempted = false
  let detectedLocale = 'und'
  let localeRestore: { originalLocale: string; steps: Step[]; assertion: Assertion; settingsPage: string } | undefined
  const healedLocators: NonNullable<UiMappingResult['healedLocators']> = []
  const assertionResults: NonNullable<UiMappingResult['assertionResults']> = []
  const configuredTimeout = mapping.executionPolicy?.timeoutMs ?? 120_000
  const deadline = inheritedDeadline ?? Date.now() + configuredTimeout
  const remaining = (requested = 15_000) => {
    const left = deadline - Date.now()
    if (left <= 0) throw new Error(`EXECUTION_WATCHDOG_TIMEOUT：执行超过 ${configuredTimeout}ms`)
    return Math.max(1, Math.min(requested, left))
  }
  try {
    if (mapping.navigation) {
      const entryUrl = resolveTargetPage(pageUrl.origin, mapping.navigation.entryPage)
      const navigationResult = await runUiMapping(page, {
        caseNo: mapping.caseNo, page: mapping.navigation.entryPage,
        steps: mapping.navigation.steps, assertions: [mapping.navigation.arrival],
      }, entryUrl, params, undefined, deadline)
      if (navigationResult.result !== 'PASS') return {
        ...navigationResult, failureStepIndex: undefined,
        failureReason: `导航锚点失败（步骤 ${navigationResult.failureStepIndex === undefined ? '到达校验' : navigationResult.failureStepIndex + 1}）：${navigationResult.failureReason || navigationResult.result}`,
      }
      const arrived = new URL(page.url())
      if (arrived.origin !== pageUrl.origin || arrived.pathname !== pageUrl.pathname
          || (pageUrl.search && arrived.search !== pageUrl.search)) {
        throw new Error(`导航到达路径不符：期望 ${pageUrl.pathname}，实际 ${arrived.pathname}`)
      }
      fixedWaitTotalMs = mapping.navigation.steps.filter(step => step.type === 'wait')
        .reduce((sum, step) => sum + (step.timeoutMs || 0), 0)
    } else {
      const response = await page.goto(pageUrl.href, { waitUntil: 'domcontentloaded', timeout: remaining(30_000) })
      if (response && response.status() >= 500) throw new Error(`被测服务 HTTP ${response.status()}`)
    }
    detectedLocale = await detectPageLocale(page, mapping)
    if (mapping.localeNormalization && !localeKeys(detectedLocale).includes(mapping.localeNormalization.targetLocale.toLowerCase())) {
      const restoreEntry = localeKeys(detectedLocale).map(key => mapping.localeNormalization!.restoreByLocale[key]).find(Boolean)
      if (!restoreEntry) throw new Error(`语言规范化未配置 ${detectedLocale} 的恢复路径，拒绝修改账号语言`)
      const settingsUrl = resolveTargetPage(pageUrl.origin, mapping.localeNormalization.settingsPage)
      const prepared = await runUiMapping(page, { caseNo: `${mapping.caseNo}-locale-prepare`, page: settingsUrl.pathname,
        steps: mapping.localeNormalization.prepareSteps, assertions: [mapping.localeNormalization.preparedAssertion],
        executionPolicy: mapping.executionPolicy, localeHints: mapping.localeHints }, settingsUrl, params, undefined, deadline)
      if (prepared.result !== 'PASS') throw new Error(`语言规范化失败：${prepared.failureReason || prepared.result}`)
      localeRestore = { originalLocale: detectedLocale, steps: restoreEntry.steps,
        assertion: restoreEntry.assertion, settingsPage: mapping.localeNormalization.settingsPage }
      const response = await page.goto(pageUrl.href, { waitUntil: 'domcontentloaded', timeout: remaining(30_000) })
      if (response && response.status() >= 500) throw new Error(`语言切换后被测服务 HTTP ${response.status()}`)
      detectedLocale = await detectPageLocale(page, mapping)
      if (!localeKeys(detectedLocale).includes(mapping.localeNormalization.targetLocale.toLowerCase()))
        throw new Error(`语言规范化未生效：期望 ${mapping.localeNormalization.targetLocale}，实际 ${detectedLocale}`)
    }
    stage = 'PRECONDITION'
    for (const condition of mapping.preconditions || []) {
      const conditionSpec = runtimeLocator(condition.locator || condition, params)
      const targetLocator = locator(page, explicitLocatorCandidates(conditionSpec, detectedLocale)[0])
      try { await targetLocator.waitFor({ state: condition.state || 'visible', timeout: remaining(condition.timeout || condition.waitBefore || 15_000) }) }
      catch (error) { throw await locatorFailureDetail(targetLocator, error) }
      if (condition.state === 'hidden') continue
      const count = await targetLocator.count()
      if (count !== 1) throw new Error(`前置数据契约定位到 ${count} 个元素；必须限定到唯一的状态数据`)
      if (condition.expected !== undefined) {
        const actual = await targetLocator.innerText({ timeout: condition.timeout || 15_000 })
        const expected = resolveData(condition.expected, params)
        const matches = condition.match === 'equals' ? actual.trim() === expected.trim() : actual.includes(expected)
        if (!matches) throw new Error('前置数据契约不满足当前用例要求')
      }
    }
    stage = 'STEP'
    for (let index = 0; index < mapping.steps.length; index++) {
      remaining()
      const step = mapping.steps[index]
      await logs.beforeStep(index)
      let observation: Observation | undefined
      failureStepIndex = index
      const data = ['fill', 'press', 'select'].includes(step.type) ? resolveData(step.data, params) : undefined
      if (mapping.uiCoverage?.role === 'POSITIVE' && index === mapping.uiCoverage.fieldStepIndex
          && !data?.trim()) throw new Error('必填项正向运行未提供有效输入')
      if (step.type === 'wait') {
        if (Object.keys(step).some(key => key !== 'type' && key !== 'timeoutMs')
            || !Number.isInteger(step.timeoutMs) || step.timeoutMs! < 100 || step.timeoutMs! > 30_000)
          throw new Error('wait 仅接受 type 和 timeoutMs，等待时长须为 100-30000 毫秒')
        fixedWaitTotalMs += step.timeoutMs!
        if (fixedWaitTotalMs > 60_000) throw new Error('固定等待总时长不能超过 60000 毫秒')
        actionAttempted = true
        await page.waitForTimeout(remaining(step.timeoutMs!))
        completedStepCount++
        continue
      }
      const baseLocator = runtimeLocator(step.locator!, params)
      const candidates = explicitLocatorCandidates(baseLocator, detectedLocale)
      let completed = false
      let lastLocatorError: unknown
      for (let attempt = 0; attempt < candidates.length; attempt++) {
        const targetLocator = locator(page, candidates[attempt])
        let dispatched = false
        try {
          if (step.type === 'waitFor') {
            const timeout = remaining(step.timeout || 15_000)
            actionAttempted = true
            if (step.expected !== undefined) await targetLocator.filter({ hasText: resolveData(step.expected, params) }).waitFor({ state: 'visible', timeout })
            else await targetLocator.waitFor({ state: step.state || 'visible', timeout })
            completed = true
            break
          }
          await targetLocator.waitFor({ state: 'visible', timeout: remaining(step.waitBefore || 15_000) })
          const irreversible = step.locator?.risk === 'IRREVERSIBLE' || step.locator?.risk === 'BLOCKING'
            || mapping.mutationProof?.submitStepIndex === index
          if (irreversible) {
            const probe = await probeStable(targetLocator, mapping.executionPolicy)
            if (!probe.stable) throw new Error(`不可逆动作候选未稳定：${JSON.stringify(probe.history)}`)
          }
          actionAttempted = true
          dispatched = true
          observation = await performStep(page, targetLocator, step, data,
            !!mapping.logAssertions?.some(rule => rule.stepIndex === index), remaining(15_000))
          completed = true
          break
        } catch (error) {
          lastLocatorError = error
          const irreversible = step.locator?.risk === 'IRREVERSIBLE' || step.locator?.risk === 'BLOCKING'
            || mapping.mutationProof?.submitStepIndex === index
          if (!locatorFailure(error) || (irreversible && dispatched)) throw await locatorFailureDetail(targetLocator, error)
        }
      }
      if (!completed) {
        const discovered = await discoverStableCandidate(page, baseLocator, mapping.executionPolicy)
        if (discovered.candidate) {
          const candidate = discovered.candidate
          const targetLocator = locator(page, candidate)
          try {
            await targetLocator.waitFor({ state: 'visible', timeout: remaining(5_000) })
            actionAttempted = true
            observation = await performStep(page, targetLocator, step, data,
              !!mapping.logAssertions?.some(rule => rule.stepIndex === index), remaining(15_000))
            healedLocators.push({ stepIndex: index, source: 'DOM_STABLE_ATTRIBUTE', locator: candidate,
              evidence: JSON.stringify(discovered.history), locale: detectedLocale })
            completed = true
          } catch (error) { lastLocatorError = error }
        }
        if (!discovered.candidate) lastLocatorError = new Error(`${failureReason(lastLocatorError || new Error('locator timeout'))}；自愈候选未收敛：${JSON.stringify(discovered.history)}`)
      }
      if (!completed) {
        const targetLocator = locator(page, candidates.at(-1) || baseLocator)
        throw await locatorFailureDetail(targetLocator, lastLocatorError || new Error('定位器无法收敛'))
      }
      if (mapping.logAssertions?.some(rule => rule.stepIndex === index)) await logs.afterStep(index, observation || { headers: {} })
      completedStepCount++
    }
    failureStepIndex = undefined
    stage = 'ASSERTION'
    for (let assertionIndex = 0; assertionIndex < mapping.assertions.length; assertionIndex++) {
      const assertion = mapping.assertions[assertionIndex]
      const assertionSpec = runtimeLocator(assertion.locator || assertion, params)
      const targetLocator = locator(page, explicitLocatorCandidates(assertionSpec, detectedLocale)[0])
      try { await targetLocator.waitFor({ state: assertion.state || 'visible', timeout: remaining(assertion.timeout || assertion.waitBefore || 15_000) }) }
      catch (error) {
        assertionResults.push({ assertionIndex, expectedRef: assertion.expectedRef, stepIndex: assertion.stepIndex,
          result: 'FAIL', reason: failureReason(error) })
        throw await locatorFailureDetail(targetLocator, error)
      }
      if (assertion.state === 'hidden') {
        assertionResults.push({ assertionIndex, expectedRef: assertion.expectedRef, stepIndex: assertion.stepIndex, result: 'PASS' })
        continue
      }
      const count = await targetLocator.count()
      if (count !== 1) throw new Error(`断言定位到 ${count} 个元素；请限定作用域或使用已核实的 nth`)
      if (assertion.expected !== undefined) {
        const actual = await targetLocator.innerText({ timeout: assertion.timeout || 15_000 })
        const expected = resolveData(assertion.expected, params)
        const matches = assertion.match === 'equals' ? actual.trim() === expected.trim()
          : actual.includes(expected)
        if (!matches) {
          assertionResults.push({ assertionIndex, expectedRef: assertion.expectedRef, stepIndex: assertion.stepIndex,
            result: 'FAIL', reason: '断言内容与预期不符' })
          throw new Error('断言内容与预期不符')
        }
      }
      assertionResults.push({ assertionIndex, expectedRef: assertion.expectedRef, stepIndex: assertion.stepIndex, result: 'PASS' })
    }
  } catch (error) {
    reason = failureReason(error)
    try {
      failureContext = { url: page.url(), body: await page.locator('body').innerText()
        .then(text => text.slice(0, 3000)).catch(() => ''),
        locatorHints: locatorFailure(error) ? await visibleLocatorHints(page) : undefined }
    } catch { /* The local trace and report still proceed after a closed page. */ }
    result = /^LOG_(?:INCONCLUSIVE|PRECHECK_FAILED)/.test(reason) ? 'ENVIRONMENT_FAILURE'
      : /^LOG_FAIL/.test(reason) ? 'ASSERTION_FAILURE'
      : stage === 'NAVIGATION' || /Target page, context or browser has been closed|browser.*disconnected|page has been closed/i.test(reason)
      ? 'ENVIRONMENT_FAILURE'
      : stage === 'PRECONDITION' ? 'DATA_FAILURE'
      : stage === 'ASSERTION' ? 'ASSERTION_FAILURE'
      : /缺少运行时测试数据参数|输入步骤缺少数据/.test(reason) ? 'DATA_FAILURE'
      : locatorFailure(error) ? 'LOCATOR_FAILURE' : 'OTHER_FAILURE'
  }
  logs.discard()
  if (localeRestore) {
    const settingsUrl = resolveTargetPage(pageUrl.origin, localeRestore.settingsPage)
    const restored = await runUiMapping(page, { caseNo: `${mapping.caseNo}-locale-restore`, page: settingsUrl.pathname,
      steps: localeRestore.steps, assertions: [localeRestore.assertion], executionPolicy: mapping.executionPolicy,
      localeHints: mapping.localeHints }, settingsUrl, params, undefined, Date.now() + configuredTimeout)
    if (restored.result !== 'PASS') {
      result = 'ENVIRONMENT_FAILURE'
      reason = `账号语言恢复失败（原语言 ${localeRestore.originalLocale}）：${restored.failureReason || restored.result}`
    }
  }
  return { result, failureStepIndex, failureReason: reason, failureContext, logEvidence: logs.evidence,
    healedLocators, detectedLocale, assertionResults,
    completedStepCount, executionState: result === 'PASS' || stage === 'ASSERTION' ? 'COMPLETED'
      : actionAttempted || completedStepCount > 0 ? 'INTERRUPTED' : 'NOT_STARTED' }
}

/** Executes a stored mapping directly. The agent is called only if a failed locator needs a proposed heal. */
export async function executeAutomationAsset(binding: Binding, capture: CaptureRuntime, projectId: number,
  assetId: number, targetUrl: string, params: Record<string, string> = {}, requestedVersion?: number,
  headless = false, adminLogs?: AdminLogRuntime, caseTitle?: string, allowUnrelatedParams = false) {
  const base = `${projectPath(projectId)}/automation-assets/${assetId}`
  const asset = await callApi<Asset>(binding, base)
  if (asset.assetType === 'API') throw new Error('该资产是接口映射，请使用接口执行工具')
  if (asset.status === 'ARCHIVED') throw new Error('自动化资产已舍弃，不能执行')
  if (asset.caseMissing) throw new Error('关联用例已不存在，不能执行；请舍弃旧资产并在现有用例上建立映射')
  if (asset.status === 'BLOCKED') throw new Error('自动化资产已阻断，请先在 AITestWork Web 人工确认')
  const versionNo = requestedVersion ?? asset.currentVersion
  if (asset.caseStale && versionNo === asset.currentVersion) {
    throw new Error('归属用例已有新版本，请项目管理者修订执行映射，不能直接复跑旧版本')
  }
  const version = await callApi<Version>(binding, `${base}/versions/${versionNo}`)
  checkUiRuntimeParams(version.mapping, params, { allowUnrelated: allowUnrelatedParams })
  if (requestedVersion === undefined && asset.status !== 'VERIFIED') {
    throw new Error('只有已验证映射允许日常直接复跑；首次验证或自愈候选须明确版本号')
  }
  if (requestedVersion === undefined && asset.reviewStatus !== 'APPROVED') {
    throw new Error('当前执行映射尚未在 AITestWork Web 审核通过，不能日常复跑')
  }
  if (version.status === 'REJECTED' || (versionNo !== asset.currentVersion
    && (versionNo <= asset.currentVersion || version.status !== 'DRAFT'))) {
    throw new Error(`版本 v${versionNo} 不可执行（状态 ${version.status}，当前版 v${asset.currentVersion}）。若它是失败候选，请调用 aitestwork_discard_auto_asset_candidate {projectId:${projectId},assetId:${assetId},versionNo:${versionNo},reason:"候选验证失败"}，然后基于当前版重新修订。`)
  }
  const pageUrl = resolveTargetPage(targetUrl, version.mapping.page)
  const started = Date.now()
  const captureRun = await capture.start(binding, projectId, pageUrl.origin,
    `自动化 ${version.mapping.caseNo} v${versionNo}`, undefined, headless)
  let mappingRun: UiMappingResult
  try {
    mappingRun = await runUiMapping(capture.pageForAutomation(binding, projectId, captureRun.sessionId),
      version.mapping, pageUrl, params, adminLogs)
  } catch (error) {
    mappingRun = { result: 'ENVIRONMENT_FAILURE', failureReason: failureReason(error),
      executionState: 'NOT_STARTED', completedStepCount: 0 }
  }
  const { result, failureStepIndex, failureReason: reason, failureContext } = mappingRun
  const runPayload: RunPayload = { requestKey: randomUUID(), versionNo, result,
    durationMs: Date.now() - started, evidenceSessionId: captureRun.sessionId,
    failureStepIndex, failureReason: reason, logEvidence: mappingRun.logEvidence }
  const localReport = async (storageStatus: 'RECORDED' | 'EVIDENCE_PENDING' | 'RUN_WRITE_PENDING') => {
    try {
      return { reportPath: await capture.writeLocalReport({ projectId, assetId,
        caseNo: version.mapping.caseNo, caseTitle, versionNo, sessionId: captureRun.sessionId, result,
        durationMs: runPayload.durationMs, stepCount: version.mapping.steps.length,
        assertionCount: version.mapping.assertions.length, failureStepIndex,
        failureReason: reason, storageStatus, startedAt: started, logEvidence: mappingRun.logEvidence,
        executionState: mappingRun.executionState, completedStepCount: mappingRun.completedStepCount }) }
    } catch (error) {
      return { reportError: failureReason(error) }
    }
  }
  let windowCloseError: string | undefined
  let browserWindowClosed: boolean | undefined
  try {
    const stopped = await capture.stop(binding, projectId, captureRun.sessionId)
    windowCloseError = stopped?.windowCloseError
    browserWindowClosed = stopped?.browserWindowClosed
  } catch (error) {
    const report = await localReport('EVIDENCE_PENDING')
    return { mode: 'AITESTWORK', status: 'EVIDENCE_PENDING', assetId, sessionId: captureRun.sessionId,
      result, failureReason: reason, failureContext, runPayload, uploadError: failureReason(error),
      executionState: mappingRun.executionState, completedStepCount: mappingRun.completedStepCount,
      windowCloseError: capture.windowCloseError?.(captureRun.sessionId),
      browserWindowClosed: capture.windowClosed?.(captureRun.sessionId), ...report }
  }
  let stored: unknown
  try {
    stored = await callApi(binding, `${base}/runs`, 'POST', runPayload)
  } catch (error) {
    const report = await localReport('RUN_WRITE_PENDING')
    return { mode: 'AITESTWORK', status: 'RUN_WRITE_PENDING', assetId, sessionId: captureRun.sessionId,
      result, failureReason: reason, failureContext, runPayload, writeError: failureReason(error),
      executionState: mappingRun.executionState, completedStepCount: mappingRun.completedStepCount,
      windowCloseError, browserWindowClosed, ...report }
  }
  const report = await localReport('RECORDED')
  return { mode: 'AITESTWORK', status: 'RECORDED', assetId, sessionId: captureRun.sessionId, result, run: stored,
    selfHealAllowed: result === 'LOCATOR_FAILURE', failureStepIndex, failureReason: reason,
    failureContext, executionState: mappingRun.executionState,
    completedStepCount: mappingRun.completedStepCount, windowCloseError, browserWindowClosed, ...report }
}
