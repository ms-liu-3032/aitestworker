import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useApp } from '../context/AppContext';
import AppIcon from '../components/AppIcon';

export default function LoginPage() {
  const { login } = useAuth();
  const { showToast } = useApp();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username || !password) return;
    setLoading(true);
    try {
      await login(username, password);
      showToast('登录成功');
      window.location.href = '/';
    } catch (err: any) {
      showToast(err.message || '登录失败', 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-shell">
      <section className="auth-brand-panel" aria-label="AITestWork 产品介绍">
        <div className="auth-brand-name"><span className="brand-mark"><i /></span><span><strong>AITestWork</strong><small>Test Ops Platform</small></span></div>
        <div className="auth-message"><span className="eyebrow">AI-ASSISTED TEST OPERATIONS</span><h1>让测试知识、用例与执行资产持续积累。</h1><p>从需求分析到 UI/API 自动化，在同一工作空间完成设计、执行、审核和跨项目复用。</p></div>
        <div className="auth-capabilities"><span><AppIcon name="cube" size={14} />TOM 业务骨架</span><span><AppIcon name="book" size={14} />Wiki 业务知识</span><span><AppIcon name="route" size={14} />可复用自动化资产</span></div>
      </section>
      <section className="auth-form-panel">
      <div className="auth-form-card">
        <div className="mb-7"><span className="eyebrow">SECURE WORKSPACE</span><h2 className="mt-2 text-xl font-semibold text-gray-900">登录测试工作空间</h2><p className="mt-1 text-sm text-gray-500">使用 AITestWork 账号继续</p></div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">用户名</label>
            <input
              type="text"
              value={username}
              onChange={e => setUsername(e.target.value)}
              autoComplete="username"
              className="instrument-input"
              placeholder="请输入用户名"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">密码</label>
            <input
              type="password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              autoComplete="current-password"
              className="instrument-input"
              placeholder="请输入密码"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="instrument-primary w-full"
          >
            {loading ? '登录中...' : '登录'}
          </button>
        </form>
      </div></section>
    </div>
  );
}
