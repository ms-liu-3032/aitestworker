import { useState, useEffect, useRef } from 'react';
import { useApp } from '../context/AppContext';
import type { CommandItem } from '../types';
import AppIcon from './AppIcon';

interface CommandPaletteProps {
  commands: CommandItem[];
}

export default function CommandPalette({ commands }: CommandPaletteProps) {
  const { commandOpen, setCommandOpen } = useApp();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const filtered = commands.filter(c =>
    c.label.toLowerCase().includes(query.toLowerCase())
  );

  const grouped = filtered.reduce<Record<string, CommandItem[]>>((acc, cmd) => {
    if (!acc[cmd.group]) acc[cmd.group] = [];
    acc[cmd.group].push(cmd);
    return acc;
  }, {});

  const flatItems = Object.values(grouped).flat();

  useEffect(() => {
    if (commandOpen) {
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [commandOpen]);

  useEffect(() => {
    if (!commandOpen) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCommandOpen(false);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex(i => Math.min(i + 1, flatItems.length - 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex(i => Math.max(i - 1, 0));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = flatItems[selectedIndex];
        if (item) {
          item.action();
          setCommandOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [commandOpen, flatItems, selectedIndex, setCommandOpen]);

  if (!commandOpen) return null;

  return (
    <div
      className="instrument-overlay fixed inset-0 z-[100] animate-fade-in"
      onClick={() => setCommandOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局命令"
        className="instrument-dialog relative mx-4 mt-20 w-auto max-w-2xl overflow-hidden sm:mx-auto sm:mt-32 sm:w-full"
        onClick={e => e.stopPropagation()}
      >
        <div className="command-search-row">
          <AppIcon name="search" size={16} />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={e => { setQuery(e.target.value); setSelectedIndex(0); }}
            placeholder="搜索项目、用例或输入命令..."
            aria-label="搜索命令"
          />
          <kbd>ESC</kbd>
        </div>
        <div className="max-h-[400px] overflow-y-auto border-t border-gray-200">
          {flatItems.length === 0 ? (
            <div className="px-4 py-8 text-center text-gray-400 text-sm">
              未找到匹配结果
            </div>
          ) : (
            (() => {
              let globalIdx = 0;
              return Object.entries(grouped).map(([group, items]) => (
                <div key={group}>
                  <div className="command-group-label">
                    {group}
                  </div>
                  {items.map(item => {
                    const idx = globalIdx++;
                    const isSelected = idx === selectedIndex;
                    return (
                      <button
                        key={item.id}
                        onClick={() => { item.action(); setCommandOpen(false); }}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        className={`command-result ${isSelected ? 'selected' : ''}`}
                      >
                        <span className="min-w-0 break-words text-gray-900">{item.label}</span>
                        {item.shortcut && (
                          <span className="shrink-0 font-mono text-[11px] text-gray-400 bg-gray-100 px-1.5 py-0.5 rounded">
                            {item.shortcut}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ));
            })()
          )}
        </div>
      </div>
    </div>
  );
}
