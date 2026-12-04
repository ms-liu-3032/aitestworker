import { validateLogMapping } from './log-assertions.js'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rmdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Mapping } from './automation.js'

export type LocalTestPoint = { id: string; title: string; pointType: string; sourceBasis: string[] }
export type LocalCase = { id: string; title: string; moduleName: string; tags?: string[];
  precondition?: string; remarks?: string; steps: string; expectedResult: string;
  sourceTestPointRefs: string[]; sourceBasis: string[]; mapping?: Mapping }
export type LocalDesign = { id: string; versionNo: number; requirementText: string;
  testPoints: LocalTestPoint[]; cases: LocalCase[]; createdAt: string; updatedAt: string }
export type LocalDesignInput = { id?: string; expectedVersion?: number; requirementText: string;
  testPoints: LocalTestPoint[]; cases: (Omit<LocalCase, 'id'> & { id?: string })[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const POINT_TYPES = new Set(['MAIN_FLOW', 'BRANCH', 'BOUNDARY', 'EXCEPTION', 'STATE', 'DATA', 'AUTH', 'CONCURRENCY', 'IDEMPOTENT'])
const CASE_DEPENDENCY = /(?:上一条|前一条|上一个|前一个|前面|之前|第\d+条).{0,12}(?:测试)?用例|(?:测试)?用例.{0,12}(?:执行|通过|完成).{0,5}(?:后|结果)/
const GENERIC_EXPECTATIONS = new Set(['成功', '操作成功', '页面正常', '显示正常', '功能正常', '符合预期', '结果正确', '校验通过', '保存成功'])

export const localDesignRules = {
  mode: 'LOCAL_ONLY',
  stages: ['理解需求与澄清阻断问题', '生成测试点和覆盖计划', '按测试点设计独立用例', '逐条质检并保存本地草稿'],
  columns: ['用例名称', '所属模块', '标签', '前置条件', '备注', '步骤描述', '预期结果'],
  sourcePolicy: '仅使用本次用户提供的需求、明确澄清及实际观察到的页面/API；没有 AITestWork 的 TOM、Wiki、正式用例和审核规则。未证实的界面词、状态与业务规则必须标成待确认。',
  independence: '每条用例都能单独执行；前置条件说明可独立准备的账号、数据与初始状态，或在本条步骤中完成准备。不能依赖上一条用例的结果。',
  steps: '从已确认入口按真实顺序写，每一步是一项可执行动作；预期结果使用同序号，写该步后可观察的页面、记录或外部结果。',
  coverage: '根据主流程、分支、等价类、边界、异常、状态、权限、并发和幂等设计必要场景；涉及表单时，依据需求和实际页面确认每个业务必填条件，设计其他输入有效而单项留空的独立校验场景，并核对错误提示和未生成成功记录。未确认的必填规则标待确认，未执行不得报告完整覆盖。一条完整流程可覆盖多个测试点，不能机械地每点一例。',
  storage: '本地草稿与执行映射仅保存在本机 DSH 数据目录；不自动写入 AITestWork，也不代表通过 AITestWork 审核。',
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label}不能为空`)
  return value.trim()
}

function requireSources(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(item => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${label}必须列出已知来源`)
  }
  return value.map(item => item.trim())
}

function numbered(value: string): string[] {
  return value.replace(/<br\s*\/?\s*>/gi, '\n').split(/\r?\n/).filter(line => line.trim())
    .map((line, index) => {
      const match = line.match(/^\s*(\d+)[.、)]\s*(.+)$/)
      if (!match || Number(match[1]) !== index + 1) throw new Error('步骤与预期必须从 1 连续编号')
      return match[2].trim()
    })
}

function validateLocatorSpec(spec: any, depth = 0): void {
  if (!spec || typeof spec !== 'object' || depth > 3
      || !['testId', 'role', 'label', 'placeholder', 'text', 'textPrefix', 'textRegex', 'css', 'nth'].includes(spec.by)
      || Object.keys(spec).some(key => !['by', 'value', 'name', 'base', 'index', 'fallback', 'within',
        'semanticKey', 'aliases', 'localizedFallbacks', 'controlType', 'risk', 'locator', 'expected', 'match', 'timeout',
        'waitBefore', 'state', 'evidence', 'expectedRef', 'stepIndex'].includes(key))) throw new Error('定位器结构无效')
  if (spec.value !== undefined && (typeof spec.value !== 'string' || spec.value.length > 500)) throw new Error('定位器 value 无效')
  if (spec.semanticKey !== undefined && (typeof spec.semanticKey !== 'string'
      || !/^[A-Za-z][A-Za-z0-9._:-]{1,127}$/.test(spec.semanticKey))) throw new Error('定位器语义键无效')
  if (spec.aliases !== undefined && (!Array.isArray(spec.aliases) || spec.aliases.length > 20
      || spec.aliases.some((item: unknown) => typeof item !== 'string' || !item.trim() || item.length > 200)))
    throw new Error('定位器别名须为至多 20 个非空文本')
  if (spec.controlType !== undefined && (typeof spec.controlType !== 'string' || spec.controlType.length > 50))
    throw new Error('定位器控件类型无效')
  if (spec.risk !== undefined && !['REVERSIBLE', 'IRREVERSIBLE', 'BLOCKING'].includes(spec.risk))
    throw new Error('定位器动作风险级别无效')
  if (spec.within) validateLocatorSpec(spec.within, depth + 1)
  if (spec.fallback !== undefined) {
    if (!Array.isArray(spec.fallback) || spec.fallback.length > 4) throw new Error('定位器 fallback 最多 4 个')
    spec.fallback.forEach((item: unknown) => validateLocatorSpec(item, depth + 1))
  }
  if (spec.localizedFallbacks !== undefined) {
    const entries = Object.entries(spec.localizedFallbacks)
    if (!spec.localizedFallbacks || typeof spec.localizedFallbacks !== 'object' || Array.isArray(spec.localizedFallbacks)
        || entries.length > 20 || entries.some(([locale, locators]) => !/^(\*|[a-zA-Z]{2,8}(?:[-_][a-zA-Z0-9]{2,8})*)$/.test(locale)
          || !Array.isArray(locators) || locators.length > 10)) throw new Error('多语言定位变体无效')
    for (const [, locators] of entries) for (const item of locators as unknown[]) validateLocatorSpec(item, depth + 1)
  }
}

export function validateLocalMapping(mapping: Mapping): void {
  if (!mapping || typeof mapping !== 'object' || typeof mapping.page !== 'string' || !mapping.page.startsWith('/')
      || mapping.page.startsWith('//') || !Array.isArray(mapping.steps) || mapping.steps.length === 0
      || mapping.steps.length > 100 || !Array.isArray(mapping.assertions) || mapping.assertions.length === 0
      || mapping.assertions.length > 30) throw new Error('本地 UI 映射需要站内页面、1–100 个步骤和 1–30 个断言')
  if (mapping.schemaVersion !== undefined && ![2, 3].includes(mapping.schemaVersion)) {
    throw new Error('执行映射 schemaVersion 只支持 2 或 3；旧映射可以省略该字段')
  }
  if ((mapping.schemaVersion === 2 || mapping.schemaVersion === 3)
      && !['READ', 'CREATE', 'UPDATE', 'DELETE'].includes(mapping.intent || '')) {
    throw new Error('schemaVersion 2/3 映射必须声明 READ/CREATE/UPDATE/DELETE 意图')
  }
  if (mapping.regressionTier !== undefined && !['SMOKE', 'REGRESSION', 'EXTENDED'].includes(mapping.regressionTier))
    throw new Error('回归层级只能是 SMOKE、REGRESSION 或 EXTENDED')
  if (mapping.localeHints !== undefined) {
    const entries = Object.entries(mapping.localeHints)
    if (!mapping.localeHints || typeof mapping.localeHints !== 'object' || Array.isArray(mapping.localeHints)
        || entries.length > 20 || entries.some(([locale, hints]) => !/^[a-zA-Z]{2,8}(?:[-_][a-zA-Z0-9]{2,8})*$/.test(locale)
          || !Array.isArray(hints) || hints.length < 1 || hints.length > 20
          || hints.some(hint => typeof hint !== 'string' || !hint.trim() || hint.length > 200))) {
      throw new Error('语言指纹须为至多 20 种语言、每种 1-20 个短文本')
    }
  }
  if (mapping.localeNormalization !== undefined) {
    const normalization = mapping.localeNormalization
    if (!normalization || typeof normalization !== 'object' || Array.isArray(normalization)
        || Object.keys(normalization).some(key => !['targetLocale', 'settingsPage', 'prepareSteps', 'preparedAssertion', 'restoreByLocale'].includes(key))
        || typeof normalization.targetLocale !== 'string'
        || !/^[a-zA-Z]{2,8}(?:[-_][a-zA-Z0-9]{2,8})*$/.test(normalization.targetLocale)
        || typeof normalization.settingsPage !== 'string' || !normalization.settingsPage.startsWith('/')
        || !Array.isArray(normalization.prepareSteps) || normalization.prepareSteps.length < 1
        || !normalization.preparedAssertion || typeof normalization.restoreByLocale !== 'object'
        || Array.isArray(normalization.restoreByLocale) || Object.keys(normalization.restoreByLocale).length < 1) {
      throw new Error('语言规范化配置无效；必须显式提供目标语言、设置页、准备动作和逐语言恢复路径')
    }
    validateLocalMapping({ caseNo: `${mapping.caseNo}-locale-prepare`, page: normalization.settingsPage,
      steps: normalization.prepareSteps, assertions: [normalization.preparedAssertion] })
    for (const [locale, restore] of Object.entries(normalization.restoreByLocale)) {
      if (!/^(\*|[a-zA-Z]{2,8}(?:[-_][a-zA-Z0-9]{2,8})*)$/.test(locale) || !restore
          || !Array.isArray(restore.steps) || restore.steps.length < 1 || !restore.assertion) {
        throw new Error('语言恢复路径无效')
      }
      validateLocalMapping({ caseNo: `${mapping.caseNo}-locale-restore`, page: normalization.settingsPage,
        steps: restore.steps, assertions: [restore.assertion] })
    }
  }
  if (mapping.expectedOutcomes !== undefined) {
    if (!Array.isArray(mapping.expectedOutcomes) || mapping.expectedOutcomes.length < 1 || mapping.expectedOutcomes.length > 100)
      throw new Error('预期条目须为 1-100 项')
    const ids = new Set<string>()
    for (const item of mapping.expectedOutcomes) {
      if (!item || typeof item.id !== 'string' || !/^[A-Za-z][A-Za-z0-9._:-]{0,63}$/.test(item.id)
          || ids.has(item.id) || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 500
          || (item.sourceRef !== undefined && (typeof item.sourceRef !== 'string' || item.sourceRef.length > 500))
          || (item.automation !== undefined && !['REQUIRED', 'MANUAL', 'NOT_APPLICABLE'].includes(item.automation)))
        throw new Error('预期条目结构无效或 ID 重复')
      ids.add(item.id)
    }
    for (const assertion of mapping.assertions) if (assertion.expectedRef !== undefined && !ids.has(assertion.expectedRef))
      throw new Error(`断言引用了不存在的预期条目：${assertion.expectedRef}`)
    for (const assertion of mapping.assertions) if (assertion.stepIndex !== undefined
        && (!Number.isInteger(assertion.stepIndex) || assertion.stepIndex < 0 || assertion.stepIndex >= mapping.steps.length))
      throw new Error('断言归因步骤序号无效')
    for (const rule of mapping.logAssertions || []) if (rule.expectedRef !== undefined && !ids.has(rule.expectedRef))
      throw new Error(`日志断言引用了不存在的预期条目：${rule.expectedRef}`)
    for (const item of mapping.expectedOutcomes.filter(item => (item.automation || 'REQUIRED') === 'REQUIRED'))
      if (!mapping.assertions.some(assertion => assertion.expectedRef === item.id))
        throw new Error(`必需预期条目 ${item.id} 没有主断言；日志不能替代主断言`)
  } else if (mapping.assertions.some(assertion => assertion.expectedRef !== undefined)
      || (mapping.logAssertions || []).some(rule => rule.expectedRef !== undefined)) {
    throw new Error('声明 expectedRef 前须先定义 expectedOutcomes')
  }
  if (mapping.knowledgeRefs !== undefined && (!Array.isArray(mapping.knowledgeRefs) || mapping.knowledgeRefs.length > 100
      || mapping.knowledgeRefs.some(item => !item || !['CASE', 'TOM', 'WIKI'].includes(item.type)
        || !['string', 'number'].includes(typeof item.id) || !String(item.id).trim()
        || (item.role !== undefined && (typeof item.role !== 'string' || item.role.length > 200)))))
    throw new Error('知识来源引用无效')
  if (mapping.schemaVersion === 3 && (!mapping.runtimeData || !mapping.regressionTier
      || !mapping.expectedOutcomes?.length || !mapping.knowledgeRefs?.length))
    throw new Error('schemaVersion 3 必须声明 runtimeData、regressionTier、expectedOutcomes 和 knowledgeRefs')
  if (mapping.executionPolicy !== undefined) {
    const policy = mapping.executionPolicy
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)
        || Object.keys(policy).some(key => !['timeoutMs', 'probeRounds', 'probeIntervalMs', 'probeTotalMs', 'stableRounds', 'irreversibleConfirm'].includes(key))
        || (policy.timeoutMs !== undefined && (!Number.isInteger(policy.timeoutMs) || policy.timeoutMs < 10_000 || policy.timeoutMs > 600_000))
        || (policy.probeRounds !== undefined && (!Number.isInteger(policy.probeRounds) || policy.probeRounds < 3 || policy.probeRounds > 10))
        || (policy.probeIntervalMs !== undefined && (!Array.isArray(policy.probeIntervalMs)
          || policy.probeIntervalMs.length < 1 || policy.probeIntervalMs.length > 10
          || policy.probeIntervalMs.some((value: unknown) => !Number.isInteger(value) || (value as number) < 0 || (value as number) > 10_000)))
        || (policy.probeTotalMs !== undefined && (!Number.isInteger(policy.probeTotalMs) || policy.probeTotalMs < 1_000 || policy.probeTotalMs > 60_000))
        || (policy.stableRounds !== undefined && (!Number.isInteger(policy.stableRounds) || policy.stableRounds < 1 || policy.stableRounds > 5))
        || (policy.irreversibleConfirm !== undefined && typeof policy.irreversibleConfirm !== 'boolean')) {
      throw new Error('执行策略无效：timeoutMs 10-600秒，probeRounds 3-10，probeIntervalMs 每项 0-10秒，probeTotalMs 1-60秒，stableRounds 1-5')
    }
  }
  if (mapping.runtimeData !== undefined) {
    const entries = Object.entries(mapping.runtimeData)
    if (!mapping.runtimeData || typeof mapping.runtimeData !== 'object' || Array.isArray(mapping.runtimeData)
        || entries.length > 50) throw new Error('运行参数契约须为至多 50 项的对象')
    for (const [name, rule] of entries) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || !rule || typeof rule !== 'object'
          || Object.keys(rule).some(key => !['required', 'minLength', 'maxLength', 'pattern', 'description'].includes(key))
          || (rule.required !== undefined && typeof rule.required !== 'boolean')
          || (rule.minLength !== undefined && (!Number.isInteger(rule.minLength) || rule.minLength < 0 || rule.minLength > 500))
          || (rule.maxLength !== undefined && (!Number.isInteger(rule.maxLength) || rule.maxLength < 1 || rule.maxLength > 500))
          || (rule.minLength !== undefined && rule.maxLength !== undefined && rule.minLength > rule.maxLength)
          || (rule.description !== undefined && (typeof rule.description !== 'string' || rule.description.length > 200))
          || (rule.pattern !== undefined && (typeof rule.pattern !== 'string' || !rule.pattern || rule.pattern.length > 128))) {
        throw new Error(`运行参数 ${name} 的契约无效`)
      }
      if (rule.pattern) { try { new RegExp(rule.pattern) } catch { throw new Error(`运行参数 ${name} 的正则无效`) } }
    }
  }
  if (mapping.preconditions !== undefined && (!Array.isArray(mapping.preconditions)
      || mapping.preconditions.length > 20)) throw new Error('前置数据契约须为 0–20 条断言')
  if (mapping.navigation) {
    const anchor = mapping.navigation
    if (Object.keys(anchor).some(key => !['entryPage', 'steps', 'arrival'].includes(key))
        || Object.keys(anchor).length !== 3 || typeof anchor.entryPage !== 'string'
        || !anchor.entryPage.startsWith('/') || anchor.entryPage.startsWith('//')
        || !Array.isArray(anchor.steps) || anchor.steps.length < 1 || anchor.steps.length > 20
        || !anchor.arrival || typeof anchor.arrival !== 'object') {
      throw new Error('导航锚点需要入口路径、1–20 个步骤和到达定位器')
    }
    validateLocalMapping({ caseNo: mapping.caseNo, page: anchor.entryPage,
      steps: anchor.steps, assertions: [anchor.arrival] })
    const navWait = anchor.steps.filter(step => step.type === 'wait')
      .reduce((sum, step) => sum + (step.timeoutMs || 0), 0)
    const featureWait = mapping.steps.filter(step => step.type === 'wait')
      .reduce((sum, step) => sum + (step.timeoutMs || 0), 0)
    if (navWait + featureWait > 60_000) throw new Error('导航和功能步骤的固定等待总时长不能超过 60000 毫秒')
  }
  validateLogMapping(mapping)
  let fixedWaitTotalMs = 0
  for (const step of mapping.steps) {
    if (step.type === 'wait') {
      if (Object.keys(step).some(key => key !== 'type' && key !== 'timeoutMs')
          || !Number.isInteger(step.timeoutMs) || step.timeoutMs! < 100 || step.timeoutMs! > 30_000) {
        throw new Error('wait 仅接受 type 和 timeoutMs，等待时长须为 100-30000 毫秒')
      }
      fixedWaitTotalMs += step.timeoutMs!
      if (fixedWaitTotalMs > 60_000) throw new Error('固定等待总时长不能超过 60000 毫秒')
      continue
    }
    if (!['click', 'fill', 'press', 'select', 'check', 'uncheck', 'waitFor', 'scroll', 'drag'].includes(step.type)
        || !step.locator || typeof step.locator !== 'object') throw new Error('本地 UI 映射步骤无效')
    validateLocatorSpec(step.locator)
    if (step.type === 'fill' || step.type === 'select') {
      const negativeClear = step.type === 'fill' && mapping.uiCoverage?.role === 'NEGATIVE'
        && mapping.uiCoverage.fieldStepIndex === mapping.steps.indexOf(step) && step.data === ''
      if (!negativeClear && (typeof step.data !== 'string' || !/^\$\{[A-Za-z][A-Za-z0-9_]*\}$/.test(step.data)))
        throw new Error('填写和选择数据须使用 ${参数名}，由每次运行的 params 注入')
    }
    if (step.type === 'scroll' && (typeof step.deltaY !== 'number' || !Number.isInteger(step.deltaY) || step.deltaY === 0
        || Math.abs(step.deltaY) > 2000 || !Number.isInteger(step.deltaX ?? 0)
        || Math.abs(step.deltaX ?? 0) > 2000 || !Number.isInteger(step.repeat ?? 1)
        || (step.repeat ?? 1) < 1 || (step.repeat ?? 1) > 10)) throw new Error('滚动参数无效')
    if (step.type === 'drag') {
      const dx = step.deltaX === undefined ? 0 : step.deltaX
      const dy = step.deltaY === undefined ? 0 : step.deltaY
      const moves = step.dragSteps === undefined ? 12 : step.dragSteps
      if (!Number.isInteger(dx) || Math.abs(dx) > 2000 || !Number.isInteger(dy) || Math.abs(dy) > 2000
          || (dx === 0 && dy === 0) || !Number.isInteger(moves) || moves < 2 || moves > 50) {
        throw new Error('拖拽参数无效')
      }
    }
  }
  for (const assertion of [...(mapping.preconditions || []), ...mapping.assertions]) {
    if (!assertion || typeof assertion !== 'object' || !(assertion.locator || assertion).by) {
      throw new Error('本地 UI 映射断言无效')
    }
    validateLocatorSpec(assertion.locator || assertion)
    if (assertion.state && !['visible', 'hidden'].includes(assertion.state)) throw new Error('断言状态无效')
    if (assertion.state === 'hidden' && assertion.expected !== undefined) throw new Error('隐藏断言不能检查文本')
    if (assertion.evidence !== undefined && !['STATE', 'RESULT', 'MESSAGE'].includes(assertion.evidence)) {
      throw new Error('断言证据类型无效')
    }
  }
  if ((mapping.schemaVersion === 2 || mapping.schemaVersion === 3) && mapping.intent !== 'READ') {
    const proof = mapping.mutationProof
    if (!proof || !Array.isArray(proof.changeStepIndexes) || !Array.isArray(proof.assertionIndexes)
        || !Number.isInteger(proof.submitStepIndex) || proof.assertionIndexes.length < 1
        || new Set(proof.changeStepIndexes).size !== proof.changeStepIndexes.length
        || new Set(proof.assertionIndexes).size !== proof.assertionIndexes.length) {
      throw new Error('增删改映射必须声明变更步骤、提交步骤和结果断言')
    }
    const submit = mapping.steps[proof.submitStepIndex]
    if (!submit || !['click', 'press'].includes(submit.type) || !submit.waitForResponse) {
      throw new Error('增删改提交步骤必须绑定可核验的业务响应')
    }
    if (mapping.intent !== 'DELETE' && proof.changeStepIndexes.length < 1) {
      throw new Error('新建或修改映射必须声明实际变更数据的步骤')
    }
    for (const index of proof.changeStepIndexes) {
      const step = mapping.steps[index]
      if (!Number.isInteger(index) || !step || !['fill', 'select', 'check', 'uncheck', 'drag', 'scroll'].includes(step.type)
          || index >= proof.submitStepIndex) throw new Error('变更步骤必须是提交前的数据或控件操作')
    }
    for (const index of proof.assertionIndexes) {
      const assertion = mapping.assertions[index]
      if (!Number.isInteger(index) || !assertion || !['STATE', 'RESULT'].includes(assertion.evidence || '')) {
        throw new Error('增删改结果必须由 STATE 或 RESULT 断言证明，不能只依赖消息提示')
      }
    }
  } else if (mapping.mutationProof !== undefined) {
    throw new Error('只有增删改映射可以声明 mutationProof')
  }
  const proof = mapping.uiCoverage
  if (proof) {
    const field = mapping.steps[proof.fieldStepIndex]
    const submit = mapping.steps[proof.submitStepIndex]
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(proof.ruleCode)
        || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(proof.fieldKey)
        || !['POSITIVE', 'NEGATIVE'].includes(proof.role)
        || !field || !submit || proof.submitStepIndex <= proof.fieldStepIndex
        || !['fill', 'select', 'check', 'uncheck'].includes(field.type) || submit.type !== 'click') {
      throw new Error('必填项映射缺少目标字段输入和提交动作')
    }
    if (proof.role === 'NEGATIVE') {
      if (field.type !== 'fill' || field.data !== ''
          || mapping.assertions[proof.errorAssertionIndex ?? -1]?.state !== 'visible'
          || mapping.assertions[proof.noSuccessAssertionIndex ?? -1]?.state !== 'hidden') {
        throw new Error('单项留空映射必须清空目标字段，并断言错误提示及无成功结果')
      }
    } else if (!field.data?.trim()) throw new Error('正向基线必须填写目标字段')
  }
  if (mapping.ruleCoverage) {
    const proof = mapping.ruleCoverage
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(proof.ruleCode)
        || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(proof.subjectKey)
        || !Number.isInteger(proof.assertionIndex) || proof.assertionIndex < 0
        || proof.assertionIndex >= mapping.assertions.length
        || mapping.assertions[proof.assertionIndex].state === 'hidden') {
      throw new Error('规则覆盖映射缺少可观察断言')
    }
  }
}

function validateDesign(input: LocalDesignInput): void {
  requireText(input.requirementText, '需求原文')
  if (!Array.isArray(input.testPoints) || input.testPoints.length === 0) throw new Error('请先生成测试点')
  if (!Array.isArray(input.cases)) throw new Error('cases 必须是数组；可先保存测试点，再补用例')
  const pointIds = new Set<string>()
  for (const point of input.testPoints) {
    if (!/^TP[1-9][0-9]*$/.test(point.id) || pointIds.has(point.id)) throw new Error('测试点 ID 必须唯一且形如 TP1')
    pointIds.add(point.id)
    requireText(point.title, '测试点名称')
    if (!POINT_TYPES.has(point.pointType)) throw new Error('测试点类型无效')
    requireSources(point.sourceBasis, '测试点来源')
  }
  const titles = new Set<string>()
  for (const item of input.cases) {
    const title = requireText(item.title, '用例名称')
    if (titles.has(title)) throw new Error('同一设计中用例名称不能重复')
    titles.add(title)
    if (!/^\/[^/\s]+(?:\/[^/\s]+)*$/.test(requireText(item.moduleName, '所属模块'))) {
      throw new Error('所属模块须写成 /页面/功能 的层级路径')
    }
    const steps = numbered(requireText(item.steps, '步骤描述'))
    const expected = numbered(requireText(item.expectedResult, '预期结果'))
    if (!steps.length || steps.length !== expected.length) throw new Error('每一步必须对应一项同序号预期')
    if (expected.some(value => GENERIC_EXPECTATIONS.has(value.replace(/[。！!，,\s]/g, '')))) {
      throw new Error('预期结果必须写可观察的具体结果')
    }
    if (CASE_DEPENDENCY.test(`${item.precondition || ''}\n${item.steps}\n${item.expectedResult}`)) {
      throw new Error('每条用例必须独立执行，不得依赖前一条用例')
    }
    if (!Array.isArray(item.sourceTestPointRefs) || !item.sourceTestPointRefs.length
        || item.sourceTestPointRefs.some(id => !pointIds.has(id))) throw new Error('用例必须引用本轮测试点')
    requireSources(item.sourceBasis, '用例来源')
    if (item.mapping) validateLocalMapping(item.mapping)
  }
}

export class LocalDesignStore {
  constructor(private readonly root = join(homedir(), '.dsh', 'aitestwork-local', 'designs')) {}

  private path(id: string): string {
    if (!UUID.test(id)) throw new Error('本地设计 ID 无效')
    return join(this.root, `${id}.json`)
  }

  async get(id: string): Promise<LocalDesign> {
    const design = JSON.parse(await readFile(this.path(id), 'utf8')) as LocalDesign
    if (design.id !== id) throw new Error('本地设计文件 ID 不匹配')
    return design
  }

  async list(): Promise<{ id: string; versionNo: number; requirementSummary: string;
    testPointCount: number; caseCount: number; updatedAt: string }[]> {
    const files = await readdir(this.root).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    })
    const designs = await Promise.all(files.filter(name => UUID.test(name.replace(/\.json$/, '')) && name.endsWith('.json'))
      .map(name => this.get(name.slice(0, -5))))
    return designs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(item => ({
      id: item.id, versionNo: item.versionNo, requirementSummary: item.requirementText.slice(0, 120),
      testPointCount: item.testPoints.length, caseCount: item.cases.length, updatedAt: item.updatedAt,
    }))
  }

  async save(input: LocalDesignInput): Promise<LocalDesign> {
    validateDesign(input)
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const id = input.id || randomUUID()
    this.path(id)
    const lock = join(this.root, `${id}.lock`)
    try { await mkdir(lock) } catch {
      const age = Date.now() - (await stat(lock)).mtimeMs
      if (age < 60_000) throw new Error('本地设计正在更新，请稍后重试')
      await rmdir(lock)
      await mkdir(lock)
    }
    try {
      const previous = input.id ? await this.get(id) : null
      if (previous && input.expectedVersion !== previous.versionNo) throw new Error('本地设计版本已变化，请重新读取后更新')
      if (!previous && input.expectedVersion !== undefined) throw new Error('新建本地设计不需要 expectedVersion')
      const oldCaseIds = new Set(previous?.cases.map(item => item.id) ?? [])
      const caseIds = new Set<string>()
      const cases = input.cases.map(item => {
        const caseId = item.id || randomUUID()
        if (!UUID.test(caseId) || caseIds.has(caseId) || (item.id && !oldCaseIds.has(caseId))) {
          throw new Error('用例 ID 无效、重复或不属于当前设计')
        }
        caseIds.add(caseId)
        const prior = previous?.cases.find(record => record.id === caseId)
        const semanticChanged = prior && ['title', 'moduleName', 'precondition', 'steps', 'expectedResult']
          .some(key => (prior as unknown as Record<string, unknown>)[key] !== (item as unknown as Record<string, unknown>)[key])
        const mapping = semanticChanged ? undefined : item.mapping
        return { ...item, id: caseId, mapping: mapping ? { ...mapping, caseNo: `LOCAL-${caseId.slice(0, 8)}` } : undefined }
      })
      const now = new Date().toISOString()
      const design: LocalDesign = { id, versionNo: (previous?.versionNo ?? 0) + 1,
        requirementText: input.requirementText, testPoints: input.testPoints, cases,
        createdAt: previous?.createdAt ?? now, updatedAt: now }
      const path = this.path(id)
      const temporary = `${path}.${randomUUID()}.tmp`
      await writeFile(temporary, JSON.stringify(design), { mode: 0o600, flag: 'wx' })
      await rename(temporary, path)
      return design
    } finally { await rmdir(lock).catch(() => undefined) }
  }

  async setMapping(designId: string, caseId: string, expectedVersion: number, mapping: Mapping): Promise<LocalDesign> {
    validateLocalMapping(mapping)
    const design = await this.get(designId)
    if (!design.cases.some(item => item.id === caseId)) throw new Error('本地设计中没有该用例 ID')
    return this.save({ id: designId, expectedVersion, requirementText: design.requirementText,
      testPoints: design.testPoints, cases: design.cases.map(item => item.id === caseId ? { ...item, mapping } : item) })
  }
}
