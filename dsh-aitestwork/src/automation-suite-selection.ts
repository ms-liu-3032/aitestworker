import { callApi, projectPath, type Binding } from './client.js'
import { checkUiRuntimeParams, type Mapping } from './automation.js'
import { checkApiRuntimeParams } from './api-automation.js'

type Asset = { id: number; assetType: 'UI' | 'API'; status: string; reviewStatus?: string;
  currentVersion: number; caseNo?: string; caseStale?: boolean; caseMissing?: boolean }
type Page = { items: Asset[]; total: number; page: number; pageSize: number }

/** The complete inventory is paged from AITestWork. A truncated list never becomes a successful full run. */
export async function selectProjectAutomationAssets(binding: Binding, projectId: number,
  commonParams: Record<string, string>, paramsByAsset: Record<string, Record<string, string>>,
  tier: 'ALL' | 'SMOKE' | 'REGRESSION' | 'EXTENDED' = 'ALL') {
  if (!Number.isSafeInteger(projectId) || projectId < 1) throw new Error('项目 ID 无效')
  if (!['ALL', 'SMOKE', 'REGRESSION', 'EXTENDED'].includes(tier)) throw new Error('自动化回归层级无效')
  const assets: Asset[] = []
  for (let page = 1; ; page++) {
    const result = await callApi<Page>(binding, `${projectPath(projectId)}/automation-assets/page?page=${page}&size=100`)
    if (!result || !Array.isArray(result.items) || !Number.isSafeInteger(result.total)
        || result.page !== page || result.pageSize !== 100) throw new Error('资产分页结果无效，不能声称全量执行')
    assets.push(...result.items)
    if (assets.length >= result.total) break
    if (page >= 100 || result.items.length === 0) throw new Error('资产检索被截断，不能声称全量执行')
  }
  if (assets.length > 1000) throw new Error('项目资产超过单轮 1000 条上限，请按模块建立可审计的多轮目标清单')
  const selected = assets.filter(asset => asset.status !== 'ARCHIVED')
  const seen = new Set<number>()
  const inspected: { asset: Asset; params: Record<string, string>; preflightError?: string; excludedByTier?: boolean }[] = []
  for (let offset = 0; offset < selected.length; offset += 20) {
    inspected.push(...await Promise.all(selected.slice(offset, offset + 20).map(async asset => {
    if (seen.has(asset.id)) throw new Error('资产分页出现重复 ID，不能声称全量执行')
    seen.add(asset.id)
    const params = { ...commonParams, ...(paramsByAsset[String(asset.id)] || {}) }
    let preflightError: string | undefined
    if (!['UI', 'API'].includes(asset.assetType)) preflightError = '资产类型无效'
    else if (asset.caseMissing) preflightError = '归属用例已不存在'
    else if (asset.caseStale) preflightError = '归属用例已更新，执行映射须修订'
    else if (asset.status !== 'VERIFIED' || asset.reviewStatus !== 'APPROVED')
      preflightError = '资产尚未完成验证和审核，不能日常复跑'
    let excludedByTier = false
    if (!preflightError) {
      try {
        const version = await callApi<{ mapping: Mapping & { regressionTier?: 'SMOKE' | 'REGRESSION' | 'EXTENDED' } }>(binding,
          `${projectPath(projectId)}/automation-assets/${asset.id}/versions/${asset.currentVersion}`)
        const assetTier = version.mapping.regressionTier || 'REGRESSION'
        excludedByTier = !(tier === 'ALL' || tier === 'EXTENDED'
          || tier === 'REGRESSION' && ['SMOKE', 'REGRESSION'].includes(assetTier)
          || tier === 'SMOKE' && assetTier === 'SMOKE')
        if (!excludedByTier) {
          if (asset.assetType === 'UI') checkUiRuntimeParams(version.mapping, params, { allowUnrelated: true })
          else checkApiRuntimeParams(version.mapping as never, params, { allowUnrelated: true })
        }
      } catch (error) { preflightError = error instanceof Error ? error.message : String(error) }
    }
    return { asset, params, preflightError, excludedByTier }
    })))
  }
  return inspected.filter(item => !item.excludedByTier)
}
