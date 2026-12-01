import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import AppIcon from '../components/AppIcon';
import CommandPalette from '../components/CommandPalette';
import { useApp } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { listProjects, listWorkerDevices, type Project, type WorkerDevice } from '../services/api';
import type { AppContext, CommandItem } from '../types';
import { displayLabel } from '../utils/displayLabels';

export default function GlobalHeader() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setCommandOpen } = useApp();
  const { user, logout } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [devices, setDevices] = useState<WorkerDevice[]>([]);
  const [collectorOpen, setCollectorOpen] = useState(false);
  const [userOpen, setUserOpen] = useState(false);
  const context: AppContext = location.pathname.startsWith('/admin') ? 'admin' : 'workspace';

  useEffect(() => {
    listProjects({ size: 100 }).then(result => setProjects(result.items)).catch(() => undefined);
    listWorkerDevices().then(setDevices).catch(() => undefined);
  }, []);

  useEffect(() => {
    const openCommands = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener('keydown', openCommands);
    return () => window.removeEventListener('keydown', openCommands);
  }, [setCommandOpen]);

  const online = devices.filter(device => device.bindStatus === 'BOUND');
  const commands: CommandItem[] = [
    ...projects.map(project => ({ id: `project-${project.id}`, label: `${project.projectName} (#${project.id})`, group: '项目', action: () => navigate(`/projects/${project.id}`) })),
    { id: 'workspace', label: '返回项目大厅', group: '导航', shortcut: '⌘H', action: () => navigate('/') },
    { id: 'collectors', label: '采集器管理', group: '导航', shortcut: '⌘C', action: () => navigate('/collectors') },
    { id: 'dsh', label: '本机 DSH 连接', group: '导航', action: () => navigate('/dsh-connections') },
    { id: 'admin', label: '管理后台', group: '导航', action: () => navigate('/admin') },
    { id: 'settings', label: '账户设置', group: '导航', shortcut: '⌘,', action: () => navigate('/settings') },
  ];

  return <>
    <header className="instrument-header">
      <button className="instrument-brand" onClick={() => navigate('/')} aria-label="AITestWork 项目大厅">
        <span className="brand-mark"><i /></span>
        <span><strong>AITestWork</strong><small>Test Ops Platform</small></span>
      </button>
      <div className="instrument-topbar">
        <div className="scope-switch" aria-label="工作区域">
          <button className={context === 'workspace' ? 'active' : ''} onClick={() => navigate('/')}>测试工作空间</button>
          <button className={context === 'admin' ? 'active' : ''} onClick={() => navigate('/admin')}>管理后台</button>
        </div>
        <button className="command-trigger" onClick={() => setCommandOpen(true)}>
          <AppIcon name="search" size={13} /><span>搜索项目、用例或输入命令…</span><kbd>⌘K</kbd>
        </button>
        <div className="header-actions">
          <div className="header-popover">
            <button className="collector-pill" onClick={() => { setCollectorOpen(value => !value); setUserOpen(false); }}>
              <i className={`status-dot ${online.length ? 'pass' : ''}`} />
              <span>{online.length ? `${online.length} 个采集器在线` : '采集器离线'}</span>
            </button>
            {collectorOpen && <div className="instrument-menu collector-menu">
              <div className="menu-label">采集器状态</div>
              {devices.length ? devices.map(device => <div className="device-row" key={device.id}><span><strong>{device.deviceName}</strong><small>{device.platform}/{device.arch}</small></span><em className={device.bindStatus === 'BOUND' ? 'online' : ''}>{device.bindStatus === 'BOUND' ? '在线' : '离线'}</em></div>) : <div className="menu-empty">暂无采集器</div>}
              <button className="menu-action" onClick={() => { navigate('/collectors'); setCollectorOpen(false); }}>管理采集器 <AppIcon name="arrow" size={11} /></button>
            </div>}
          </div>
          <div className="header-popover">
            <button className="header-avatar" onClick={() => { setUserOpen(value => !value); setCollectorOpen(false); }} title={user?.displayName || user?.username || '用户'}>{(user?.displayName || user?.username || '用').charAt(0)}</button>
            {userOpen && <div className="instrument-menu user-menu">
              <div className="user-summary"><strong>{user?.displayName || user?.username}</strong><small>{displayLabel(user?.roleCode, '普通用户')}</small></div>
              <button onClick={() => { navigate('/dsh-connections'); setUserOpen(false); }}><AppIcon name="link" size={14} />本机 DSH 连接</button>
              <button onClick={() => { navigate('/settings'); setUserOpen(false); }}><AppIcon name="settings" size={14} />设置</button>
              <button className="danger" onClick={() => { logout(); setUserOpen(false); }}><AppIcon name="logout" size={14} />退出登录</button>
            </div>}
          </div>
        </div>
      </div>
    </header>
    <CommandPalette commands={commands} />
  </>;
}
