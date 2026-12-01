import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const apiMocks = vi.hoisted(() => ({
  listUiCoverageTasks: vi.fn(), listPendingUiExecutionRules: vi.fn(), getUiCoverageTask: vi.fn(),
  decideUiCoverageTaskRule: vi.fn(), confirmUiCoverageTask: vi.fn(), approveUiExecutionRule: vi.fn(),
}));
const showToast = vi.hoisted(() => vi.fn());

vi.mock('../context/AppContext', () => ({ useApp: () => ({ showToast }) }));
vi.mock('react-router-dom', () => ({ useParams: () => ({ projectId: '1' }) }));
vi.mock('../services/api', () => apiMocks);

import UiCoverageTasks from '../pages/project/UiCoverageTasks';

const task = {
  taskId: 9, taskKey: 'task-9', targetOrigin: 'https://example.test', inventoryStatus: 'UNCONFIRMED',
  result: 'INVENTORY_UNCONFIRMED', requiredCount: 1, coveredCount: 0,
  rules: [{ ruleCode: 'UI_REQUIRED_FIELD', ruleVersion: 1, checkKind: 'FIELD_PAIR',
    applicability: 'UNKNOWN', status: 'PENDING' }],
  obligations: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.listUiCoverageTasks.mockImplementation((_project: number, page: number, size: number) => Promise.resolve({
    items: page === 1 ? [task] : [{ ...task, taskId: 19, taskKey: 'task-19' }], total: 11, page, pageSize: size,
  }));
  apiMocks.listPendingUiExecutionRules.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 10 });
  apiMocks.getUiCoverageTask.mockResolvedValue(task);
  apiMocks.decideUiCoverageTaskRule.mockResolvedValue({ ...task, rules: [{ ...task.rules[0], applicability: 'APPLICABLE', reason: '页面包含表单' }] });
  vi.spyOn(window, 'prompt').mockReturnValue('页面包含表单');
});
describe('UiCoverageTasks', () => {
  it('loads tasks with server pagination and opens one task in a usable side sheet', async () => {
    render(<UiCoverageTasks />);
    expect(await screen.findByText('#9')).toBeInTheDocument();
    expect(apiMocks.listUiCoverageTasks).toHaveBeenCalledWith(1, 1, 10);

    fireEvent.click(screen.getByRole('button', { name: '处理' }));
    expect(await screen.findByRole('dialog', { name: 'UI 测试任务 9' })).toBeInTheDocument();
    expect(screen.getByText(/1 条规则待判断/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '设为适用' }));
    await waitFor(() => expect(apiMocks.decideUiCoverageTaskRule)
      .toHaveBeenCalledWith(1, 9, 'UI_REQUIRED_FIELD', 'APPLICABLE', '页面包含表单'));

    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getByRole('button', { name: '下一页' }));
    expect(await screen.findByText('#19')).toBeInTheDocument();
    expect(apiMocks.listUiCoverageTasks).toHaveBeenLastCalledWith(1, 2, 10);
  });
});

