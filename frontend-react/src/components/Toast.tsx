import { useApp } from '../context/AppContext';

export default function ToastContainer() {
  const { toasts, removeToast } = useApp();

  if (toasts.length === 0) return null;

  return (
    <div className="instrument-toasts" aria-live="polite" aria-atomic="false">
      {toasts.map(toast => (
        <div
          key={toast.id}
          onClick={() => removeToast(toast.id)}
          className={`instrument-toast ${toast.type || 'success'} animate-fade-in`}
          role={toast.type === 'error' ? 'alert' : 'status'}
        >
          <span className="status-dot" aria-hidden="true" />
          {toast.message}
        </div>
      ))}
    </div>
  );
}
