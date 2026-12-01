// ===== 路由上下文 =====
export type AppContext = 'workspace' | 'admin';

// ===== 路由状态 =====
export type PageRoute =
  | { name: 'workspace' }
  | { name: 'project'; projectId: number; tab?: string }
  | { name: 'collectors' }
  | { name: 'settings' }
  | { name: 'admin'; tab?: string };

// ===== 命令面板项 =====
export interface CommandItem {
  id: string;
  label: string;
  shortcut?: string;
  action: () => void;
  group: string;
}

// ===== Toast =====
export interface ToastMessage {
  id: string;
  message: string;
  type: 'success' | 'error' | 'info';
}

// ===== 项目侧边栏导航 =====
export interface ProjectNavItem {
  key: string;
  label: string;
  icon: import('../components/AppIcon').AppIconName;
}

// ===== 管理后台侧边栏导航 =====
export interface AdminNavItem {
  key: string;
  label: string;
  icon: import('../components/AppIcon').AppIconName;
}

// ===== 项目侧边栏菜单定义 =====
export const PROJECT_NAV_ITEMS: ProjectNavItem[] = [
  { key: 'overview', label: '项目概览', icon: 'grid' },
  { key: 'generation', label: '测试用例生成', icon: 'spark' },
  { key: 'trace', label: '测试执行轨迹', icon: 'video' },
  { key: 'assets', label: '资产总览', icon: 'archive' },
  { key: 'mini-tom', label: '业务骨架 TOM', icon: 'cube' },
  { key: 'wiki', label: '业务知识 Wiki', icon: 'book' },
  { key: 'local-cases', label: '本地用例库', icon: 'cases' },
  { key: 'formal-cases', label: '正式用例库', icon: 'check' },
  { key: 'automation-assets', label: '自动化资产', icon: 'route' },
  { key: 'ui-coverage', label: 'UI 规则任务', icon: 'shield' },
  { key: 'tools', label: '测试小工具', icon: 'terminal' },
  { key: 'settings', label: '项目设置', icon: 'settings' },
];

// ===== 管理后台菜单定义 =====
export const ADMIN_NAV_ITEMS: AdminNavItem[] = [
  { key: 'users', label: '用户管理', icon: 'users' },
  { key: 'models', label: '模型配置', icon: 'cpu' },
  { key: 'prompts', label: '公共提示词库', icon: 'terminal' },
  { key: 'asset-center', label: '资产中心', icon: 'archive' },
  { key: 'scan', label: '系统配置', icon: 'search' },
  { key: 'loop', label: '学习回灌', icon: 'refresh' },
  { key: 'diagnostics', label: '运行诊断', icon: 'activity' },
];
