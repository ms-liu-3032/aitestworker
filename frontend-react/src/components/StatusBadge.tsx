import { statusLabel } from '../utils/displayLabels';

interface StatusBadgeProps {
  status: 'online' | 'offline' | 'warning' | 'active' | 'archived' | string;
  label?: string;
}

const statusConfig: Record<string, { dotColor: string; textColor: string; label: string }> = {
  online: { dotColor: 'bg-green-500', textColor: 'text-green-600', label: '在线' },
  offline: { dotColor: 'bg-gray-400', textColor: 'text-gray-500', label: '离线' },
  warning: { dotColor: 'bg-yellow-500', textColor: 'text-yellow-600', label: '警告' },
  active: { dotColor: 'bg-green-500', textColor: 'text-gray-500', label: '已生效' },
  archived: { dotColor: 'bg-gray-400', textColor: 'text-gray-500', label: '已归档' },
};

export default function StatusBadge({ status, label }: StatusBadgeProps) {
  const config = statusConfig[status] || { dotColor: 'bg-gray-400', textColor: 'text-gray-500', label: statusLabel(status) };
  const displayLabel = label || config.label;

  return (
    <div className="status-inline">
      <span className={`status-dot ${config.dotColor}`} aria-hidden="true" />
      <span className={config.textColor}>{displayLabel}</span>
    </div>
  );
}
