import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import AppIcon from '../components/AppIcon';
import { ADMIN_NAV_ITEMS } from '../types';

export default function AdminLayout() {
  const navigate = useNavigate();
  const currentTab = useLocation().pathname.split('/')[2] || 'users';
  return <div className="instrument-shell">
    <aside className="instrument-sidebar" aria-label="管理后台导航">
      <button className="sidebar-context" onClick={() => navigate('/')} title="返回项目大厅">
        <span className="context-mark">M</span>
        <span className="context-copy"><strong>管理后台</strong><small>系统级配置</small></span>
      </button>
      <nav className="sidebar-nav">
        <div className="sidebar-label">系统管理</div>
        {ADMIN_NAV_ITEMS.map(item => <button key={item.key}
          aria-current={currentTab === item.key ? 'page' : undefined}
          className={`sidebar-item ${currentTab === item.key ? 'active' : ''}`}
          onClick={() => navigate(`/admin/${item.key}`)} title={item.label}>
          <AppIcon name={item.icon} size={15} /><span>{item.label}</span>
        </button>)}
        <div className="sidebar-label sidebar-label-spaced">工作台</div>
        <button className="sidebar-item" onClick={() => navigate('/')}><AppIcon name="arrow" size={13} /><span>返回项目大厅</span></button>
      </nav>
      <div className="sidebar-foot">需要管理员权限</div>
    </aside>
    <main id="main-content" className="instrument-content" tabIndex={-1}><Outlet /></main>
  </div>;
}
