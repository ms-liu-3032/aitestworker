import { useEffect, type ReactNode } from 'react';
import { useApp } from '../context/AppContext';
import AppIcon from './AppIcon';

interface ModalProps {
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
}

export default function Modal({ title, children, onClose, footer }: ModalProps) {
  const { setModal } = useApp();

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        setModal(null);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose, setModal]);

  return (
    <div
      className="instrument-overlay fixed inset-0 z-[100] flex items-start justify-center overflow-y-auto px-4 py-6 sm:pt-24 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
          setModal(null);
        }
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="app-modal-title" className="instrument-dialog relative flex max-h-[calc(100vh-3rem)] w-full max-w-lg flex-col overflow-hidden">
        <div className="instrument-dialog-head">
          <h3 id="app-modal-title" className="min-w-0 break-words">{title}</h3>
          <button
            onClick={() => { onClose(); setModal(null); }}
            className="instrument-dialog-close"
            aria-label="关闭弹窗"
          >
            <AppIcon name="close" size={16} />
          </button>
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto px-6 py-4">{children}</div>
        {footer && (
          <div className="flex flex-wrap justify-end gap-3 border-t border-gray-200 px-6 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
