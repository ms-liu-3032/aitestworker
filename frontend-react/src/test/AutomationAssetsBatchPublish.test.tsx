import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiMocks = vi.hoisted(() => ({
  listAutomationAssetsPage: vi.fn(), getAutomationAsset: vi.fn(), getAutomationPermissions: vi.fn(),
  listAutomationPublications: vi.fn(), listAutomationAdoptions: vi.fn(),
  requestSystemAutomationPublication: vi.fn(), reviewSystemAutomationPublication: vi.fn(),
  withdrawAutomationPublication: vi.fn(),
  batchPromoteAutomationDrafts: vi.fn(), preflightPromoteAutomationDrafts: vi.fn(), batchPublishAutomationAssets: vi.fn(),
  batchRequestSystemAutomation: vi.fn(), batchApproveSystemAutomation: vi.fn(), batchApproveAutomationVersions: vi.fn(),
  getAutomationVersion: vi.fn(), listAutomationRuns: vi.fn(), getAutomationApiEvidence: vi.fn(),
  proposeAutomationVersion: vi.fn(), publishAutomationAsset: vi.fn(), unblockAutomationAsset: vi.fn(),
  approveAutomationVersion: vi.fn(), archiveAutomationAsset: vi.fn(), discardAutomationCandidate: vi.fn(),
}));
const showToast = vi.hoisted(() => vi.fn());
const location = vi.hoisted(() => ({ search: '' }));

vi.mock('../context/AppContext', () => ({ useApp: () => ({ showToast }) }));
vi.mock('react-router-dom', () => ({
  useParams: () => ({ projectId: '1' }), useSearchParams: () => [new URLSearchParams(location.search)],
  Link: ({ children, to, ...props }: any) => <a href={to} {...props}>{children}</a>,
}));
vi.mock('../services/api', () => apiMocks);

import AutomationAssets from '../pages/project/AutomationAssets';

const asset = (id: number, overrides: Record<string, unknown> = {}) => ({
  id, projectId: 1, caseKind: 'FORMAL', caseId: id, caseNo: `CASE-${id}`, caseTitle: `用例名称 ${id}`, assetType: 'UI',
  status: 'VERIFIED', currentVersion: 2, latestVersion: 2, healCount: 0, createdBy: 1,
  sourceCaseVersion: 1, caseVersion: 1, caseStale: false, caseMissing: false,
  reviewStatus: 'APPROVED', ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  location.search = '';
  apiMocks.listAutomationAssetsPage.mockResolvedValue({
    items: [asset(1), asset(2, { assetType: 'API' }), asset(3, { caseKind: 'DRAFT' }),
      asset(4, { reusablePublicationId: 44 })],
    total: 4, page: 1, pageSize: 50,
  });
  apiMocks.listAutomationPublications.mockResolvedValue([]);
  apiMocks.getAutomationVersion.mockResolvedValue({ versionNo: 2, mapping: { caseNo: 'CASE-251' } });
  apiMocks.listAutomationRuns.mockResolvedValue([]);
  apiMocks.getAutomationPermissions.mockResolvedValue({ canManage: true, canReviewSystem: true });
  apiMocks.batchPublishAutomationAssets.mockResolvedValue([
    { assetId: 1, versionNo: 2, publicationId: 11 },
    { assetId: 2, versionNo: 2, publicationId: 12 },
  ]);
  apiMocks.batchPromoteAutomationDrafts.mockResolvedValue([{ assetId: 3, formalCaseId: 103, versionNo: 2 }]);
  apiMocks.preflightPromoteAutomationDrafts.mockImplementation((_project: number, targets: { assetId: number }[]) =>
    Promise.resolve(targets.map(target => ({ assetId: target.assetId, caseNo: `CASE-${target.assetId}`, eligible: true }))));
  apiMocks.batchRequestSystemAutomation.mockResolvedValue([{ id: 77 }]);
  apiMocks.batchApproveSystemAutomation.mockResolvedValue([{ id: 77, status: 'ACTIVE' }]);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('AutomationAssets detail navigation', () => {
  it('expands the selected asset detail immediately below its table row', async () => {
    render(<AutomationAssets />);
    const caseCell = await screen.findByText('用例名称 1');
    const row = caseCell.closest('tr');
    fireEvent.click(row!.querySelector('button')!);
    await screen.findByText(/用例名称 1 · UI 映射 v2/);
    expect(row?.nextElementSibling).toHaveTextContent('执行映射');
  });

  it('opens an older asset by ID even when it is outside the current page', async () => {
    location.search = 'assetId=251';
    apiMocks.getAutomationAsset.mockResolvedValue(asset(251));
    render(<AutomationAssets />);
    await waitFor(() => expect(apiMocks.getAutomationAsset).toHaveBeenCalledWith(1, 251));
    await screen.findByText(/用例名称 251 · UI 映射 v2/);
  });

  it('shows data, expectation and knowledge attribution as a human-readable contract', async () => {
    apiMocks.getAutomationVersion.mockResolvedValue({ versionNo: 2, mapping: {
      caseNo: 'CASE-1', regressionTier: 'SMOKE', runtimeData: { tenantId: { required: true, description: '租户编号' } },
      expectedOutcomes: [{ id: 'e1', title: '保存后显示成功' }],
      knowledgeRefs: [{ type: 'TOM', id: 73, role: '状态骨架' }],
      assertions: [{ expectedRef: 'e1' }],
    } });
    render(<AutomationAssets />);
    await screen.findByText('用例名称 1');
    fireEvent.click(screen.getAllByRole('button', { name: '查看详情' })[0]);
    await screen.findByText((_content, element) => element?.tagName === 'LI'
      && element.textContent?.includes('tenantId（必填）') === true);
    expect(screen.getByText((_content, element) => element?.tagName === 'LI'
      && element.textContent?.includes('e1 · 保存后显示成功 · 主断言 1 条') === true)).toBeInTheDocument();
    expect(screen.getByText((_content, element) => element?.tagName === 'LI'
      && element.textContent?.includes('TOM #73 · 状态骨架') === true)).toBeInTheDocument();
    expect(screen.getByText(/回归层级：SMOKE/)).toBeInTheDocument();
    expect(screen.getByText('查看技术映射 JSON')).toBeInTheDocument();
  });
})

describe('AutomationAssets system publication review', () => {
  it('routes a pending system-level request to the admin review action', async () => {
    const current = asset(5, { reusablePublicationId: 44, systemRequestId: 77 });
    apiMocks.listAutomationAssetsPage.mockResolvedValue({ items: [current], total: 1, page: 1, pageSize: 50 });
    apiMocks.listAutomationPublications.mockResolvedValue([{ id: 77, assetId: 5, projectId: 1,
      versionNo: 2, scope: 'SYSTEM', status: 'PENDING_REVIEW', publishedBy: 1,
      publishedAt: '2026-11-27T00:00:00', adoptionCount: 0 }]);
    apiMocks.reviewSystemAutomationPublication.mockResolvedValue({ status: 'ACTIVE' });
    apiMocks.getAutomationAsset.mockResolvedValue(asset(5, { reusablePublicationId: 44, systemPublicationId: 77 }));
    render(<AutomationAssets />);
    await screen.findByText('用例名称 5');
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    fireEvent.click(await screen.findByRole('button', { name: '审核通过' }));
    await waitFor(() => expect(apiMocks.reviewSystemAutomationPublication)
      .toHaveBeenCalledWith(1, 5, 77, true, ''));
  });
})

describe('AutomationAssets bulk reusable publication', () => {
  it('exposes the missing draft-to-project batch path for verified personal assets', async () => {
    render(<AutomationAssets />);
    await screen.findByText('用例名称 3');
    expect(screen.getByLabelText('批量操作')).toHaveValue('PROMOTE');
    expect(screen.getByLabelText('选择资产 CASE-3')).toBeEnabled();
    fireEvent.click(screen.getByLabelText('选择本页全部可提交草稿资产'));
    fireEvent.click(screen.getByRole('button', { name: '批量提交项目正式资产（1）' }));
    await waitFor(() => expect(apiMocks.batchPromoteAutomationDrafts).toHaveBeenCalledWith(1, [
      { assetId: 3, versionNo: 2 },
    ]));
  });

  it('submits only approved formal versions in one batch', async () => {
    render(<AutomationAssets />);
    await screen.findByText('用例名称 1');
    fireEvent.change(screen.getByLabelText('批量操作'), { target: { value: 'PUBLISH' } });
    await screen.findByLabelText('选择本页全部可发布资产');
    expect(screen.getByLabelText('选择资产 CASE-3')).toBeDisabled();
    expect(screen.getByLabelText('选择资产 CASE-4')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('选择本页全部可发布资产'));
    fireEvent.click(screen.getByRole('button', { name: '批量发布复用版（2）' }));
    await waitFor(() => expect(apiMocks.batchPublishAutomationAssets).toHaveBeenCalledWith(1, [
      { assetId: 1, versionNo: 2 }, { assetId: 2, versionNo: 2 },
    ]));
    expect(showToast).toHaveBeenCalledWith('已提交 2 项冻结复用版');
  });

  it('preflights a mixed selection and submits only eligible draft mappings', async () => {
    apiMocks.listAutomationAssetsPage.mockResolvedValue({
      items: [asset(31, { caseKind: 'DRAFT' }), asset(32, { caseKind: 'DRAFT' })],
      total: 2, page: 1, pageSize: 50,
    });
    apiMocks.preflightPromoteAutomationDrafts.mockResolvedValue([
      { assetId: 31, caseNo: 'CASE-31', eligible: true },
      { assetId: 32, caseNo: 'CASE-32', eligible: false, reason: '正式用例已有同类型自动化映射' },
    ]);
    render(<AutomationAssets />);
    await screen.findByText('用例名称 31');
    fireEvent.click(screen.getByLabelText('选择本页全部可提交草稿资产'));
    fireEvent.click(screen.getByRole('button', { name: '批量提交项目正式资产（2）' }));
    await waitFor(() => expect(apiMocks.batchPromoteAutomationDrafts).toHaveBeenCalledWith(1, [
      { assetId: 31, versionNo: 2 },
    ]));
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('已排除 1 项'), 'error');
  });

  it('submits reusable mappings for system review in one batch', async () => {
    render(<AutomationAssets />);
    await screen.findByText('用例名称 4');
    fireEvent.change(screen.getByLabelText('批量操作'), { target: { value: 'SYSTEM' } });
    fireEvent.click(await screen.findByLabelText('选择本页全部可申请系统级资产'));
    fireEvent.click(screen.getByRole('button', { name: '批量申请系统级审核（1）' }));
    await waitFor(() => expect(apiMocks.batchRequestSystemAutomation).toHaveBeenCalledWith(1, [
      { assetId: 4, versionNo: 2 },
    ]));
  });

  it('lets platform admin approve pending system applications in one batch', async () => {
    apiMocks.listAutomationAssetsPage.mockResolvedValue({
      items: [asset(5, { reusablePublicationId: 44, systemRequestId: 77 })], total: 1, page: 1, pageSize: 50,
    });
    render(<AutomationAssets />);
    await screen.findByText('用例名称 5');
    fireEvent.change(screen.getByLabelText('批量操作'), { target: { value: 'SYSTEM_REVIEW' } });
    fireEvent.click(await screen.findByLabelText('选择本页全部待审系统级申请'));
    fireEvent.click(screen.getByRole('button', { name: '批量通过系统级申请（1）' }));
    await waitFor(() => expect(apiMocks.batchApproveSystemAutomation).toHaveBeenCalledWith(1, [
      { assetId: 5, publicationId: 77 },
    ]));
  });

  it('shows why a row cannot be selected for the current operation', async () => {
    render(<AutomationAssets />);
    await screen.findByText('用例名称 1');
    expect(screen.getByLabelText('选择资产 CASE-1')).toBeDisabled();
    expect(screen.getAllByText('已属于项目正式用例').length).toBeGreaterThan(0);
    expect(screen.getByText(/当前批量操作：提交项目正式资产/)).toBeInTheDocument();
  });

  it('selects multiple pending mappings and approves them with natural-language confirmation', async () => {
    apiMocks.listAutomationAssetsPage.mockResolvedValue({
      items: [asset(11, { reviewStatus: 'PENDING' }), asset(12, { reviewStatus: 'PENDING' })],
      total: 2, page: 1, pageSize: 50,
    });
    apiMocks.batchApproveAutomationVersions.mockResolvedValue([]);
    render(<AutomationAssets />);
    await screen.findByText('用例名称 11');
    fireEvent.change(screen.getByLabelText('批量操作'), { target: { value: 'REVIEW' } });
    fireEvent.click(await screen.findByLabelText('选择本页全部可审核资产'));
    fireEvent.click(screen.getByRole('button', { name: '批量审核已选（2）' }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledWith('确认审核通过已选择的 2 项执行映射？通过后可用于日常复跑。'));
    await waitFor(() => expect(apiMocks.batchApproveAutomationVersions).toHaveBeenCalledWith(1, [
      { assetId: 11, versionNo: 2 }, { assetId: 12, versionNo: 2 },
    ]));
  });

  it('keeps selected assets across asset pages and submits them together', async () => {
    apiMocks.listAutomationAssetsPage.mockImplementation((_project: number, requestedPage: number) => Promise.resolve({
      items: requestedPage === 1
        ? [asset(21, { reviewStatus: 'PENDING' })]
        : [asset(71, { reviewStatus: 'PENDING' })],
      total: 51, page: requestedPage, pageSize: 50,
    }));
    apiMocks.batchApproveAutomationVersions.mockResolvedValue([]);
    render(<AutomationAssets />);
    await screen.findByText('用例名称 21');
    fireEvent.change(screen.getByLabelText('批量操作'), { target: { value: 'REVIEW' } });
    fireEvent.click(await screen.findByLabelText('选择资产 CASE-21'));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    await screen.findByText('用例名称 71');
    expect(screen.getByText(/已跨页选择 1 项/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('选择资产 CASE-71'));
    fireEvent.click(screen.getByRole('button', { name: '批量审核已选（2）' }));
    await waitFor(() => expect(apiMocks.batchApproveAutomationVersions).toHaveBeenCalledWith(1, [
      { assetId: 21, versionNo: 2 }, { assetId: 71, versionNo: 2 },
    ]));
  });

  it('filters pending mappings and selects every matching review target in one action', async () => {
    apiMocks.listAutomationAssetsPage.mockResolvedValue({
      items: [asset(31, { reviewStatus: 'PENDING' }), asset(32, { reviewStatus: 'PENDING' })],
      total: 2, page: 1, pageSize: 100,
    });
    render(<AutomationAssets />);
    await screen.findByText('用例名称 31');
    fireEvent.change(screen.getByLabelText('审核状态'), { target: { value: 'PENDING' } });
    fireEvent.change(screen.getByLabelText('批量操作'), { target: { value: 'REVIEW' } });
    const selectAll = screen.getByRole('button', { name: '选择全部符合项' });
    await waitFor(() => expect(selectAll).toBeEnabled());
    fireEvent.click(selectAll);
    await waitFor(() => expect(screen.getByRole('button', { name: '批量审核已选（2）' })).toBeEnabled());
    expect(apiMocks.listAutomationAssetsPage).toHaveBeenCalledWith(1, 1, 100, 'ALL', 'ALL', 'PENDING', 'ALL', '');
  });
});
