import { useEffect, useState } from 'react';
import { Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import AppIcon from '../components/AppIcon';
import { getProject, type Project } from '../services/api';
import { PROJECT_NAV_ITEMS } from '../types';

export default function ProjectLayout() {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const currentTab = location.pathname.split('/')[3] || 'overview';

  useEffect(() => {
    if (!projectId) return;
    setLoading(true);
    getProject(Number(projectId)).then(setProject).catch(() => setProject(null)).finally(() => setLoading(false));
  }, [projectId]);

  if (loading) return <div className="shell-state"><span className="instrument-spinner" /><span>正在读取项目工作区</span></div>;
  if (!project) return <div className="shell-state"><AppIcon name="alert" size={24} /><strong>项目不存在或无权访问</strong><button onClick={() => navigate('/')} className="instrument-link">返回项目大厅</button></div>;

  return <div className="instrument-shell">
    <aside className="instrument-sidebar" aria-label="项目导航">
      <button className="sidebar-context" onClick={() => navigate('/')} title="返回项目大厅">
        <span className="context-mark">{project.projectName.charAt(0)}</span>
        <span className="context-copy"><strong>{project.projectName}</strong><small><i className={`status-dot ${project.status === 'ACTIVE' ? 'pass' : ''}`} />{project.status === 'ACTIVE' ? '运行中' : '已归档'}</small></span>
      </button>
      <nav className="sidebar-nav">
        <div className="sidebar-label">工作区</div>
        {PROJECT_NAV_ITEMS.map(item => <button key={item.key}
          aria-current={currentTab === item.key ? 'page' : undefined}
          className={`sidebar-item ${currentTab === item.key ? 'active' : ''}`}
          onClick={() => navigate(`/projects/${projectId}/${item.key}`)} title={item.label}>
          <AppIcon name={item.icon} size={15} /><span>{item.label}</span>
        </button>)}
        <div className="sidebar-label sidebar-label-spaced">管理后台</div>
        <button className="sidebar-item" onClick={() => navigate('/admin')}><AppIcon name="grid" size={15} /><span>平台管理</span><AppIcon name="arrow" size={11} className="sidebar-tail" /></button>
      </nav>
      <div className="sidebar-foot">ID: {project.id} · 更新于 {new Date(project.updatedAt).toLocaleDateString('zh-CN')}</div>
    </aside>
    <main id="main-content" className="instrument-content" tabIndex={-1}><Outlet /></main>
  </div>;
}
