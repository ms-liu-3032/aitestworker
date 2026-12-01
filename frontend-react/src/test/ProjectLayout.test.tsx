import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const apiMocks = vi.hoisted(() => ({ getProject: vi.fn() }));
const router = vi.hoisted(() => ({ pathname: '/projects/7/automation-assets', navigate: vi.fn() }));

vi.mock('../services/api', () => apiMocks);
vi.mock('react-router-dom', () => ({
  Outlet: () => <div>项目内容</div>,
  useLocation: () => ({ pathname: router.pathname }),
  useNavigate: () => router.navigate,
  useParams: () => ({ projectId: '7' }),
}));

import ProjectLayout from '../layouts/ProjectLayout';

describe('ProjectLayout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    router.pathname = '/projects/7/automation-assets';
    apiMocks.getProject.mockResolvedValue({
      id: 7, projectName: '回归项目', status: 'ACTIVE', updatedAt: '2026-12-01T12:00:00',
    });
  });

  it('marks the actual third path segment as the active workspace navigation item', async () => {
    render(<ProjectLayout />);
    await waitFor(() => expect(apiMocks.getProject).toHaveBeenCalledWith(7));
    expect(await screen.findByRole('button', { name: '自动化资产' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('main')).toHaveTextContent('项目内容');
  });
});
