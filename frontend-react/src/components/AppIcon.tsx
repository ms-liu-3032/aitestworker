import type { CSSProperties } from 'react';

const paths = {
  grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  folder: 'M3 6.5A1.5 1.5 0 0 1 4.5 5h4l1.6 2H19a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 18H4.5A1.5 1.5 0 0 1 3 16.5z',
  spark: 'M12 3.5l1.9 4.9 4.9 1.9-4.9 1.9L12 17.1l-1.9-4.9L5.2 10.3l4.9-1.9zM18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  cases: 'M5 4.5h11l3 3v12H5zM8 9h7M8 12.5h7M8 16h4',
  route: 'M4 19V8a3 3 0 0 1 3-3h7M11 2l3 3-3 3M20 5v11a3 3 0 0 1-3 3H7M13 22l-3-3 3-3',
  book: 'M4 4.5h6.5a2 2 0 0 1 2 2V20a1.5 1.5 0 0 0-1.5-1.5H4zM20 4.5h-6.5a2 2 0 0 0-2 2V20a1.5 1.5 0 0 1 1.5-1.5H20z',
  cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  terminal: 'M3 5.5h18v13H3zM7 10l2.5 2L7 14M12.5 14.5H17',
  activity: 'M3 12h4l2.5-6 4 13 2.5-7H21',
  users: 'M8 11a3.2 3.2 0 1 0 0-6.4A3.2 3.2 0 0 0 8 11zM2.5 19.5c0-3 2.5-5 5.5-5s5.5 2 5.5 5M16 5.2a3 3 0 0 1 0 5.8M18 14.8c2 .6 3.5 2.3 3.5 4.7',
  cpu: 'M7 7h10v10H7zM4 10h3M4 14h3M17 10h3M17 14h3M10 4v3M14 4v3M10 17v3M14 17v3',
  plug: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  video: 'M3 6.5h11v11H3zM14 10l6-3v10l-6-3',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 7 19.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 13.6H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.7 7L4.6 7a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 2.9-1.2V3a2 2 0 1 1 4 0v.1A1.7 1.7 0 0 0 17 4.7l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0 1.2 2.9H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1.1z',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L21 21',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 11a8 8 0 1 0-2.3 6.3M20 4v7h-7',
  check: 'M4.5 12.5l4.5 4.5L19.5 6.5',
  close: 'M6 6l12 12M18 6L6 18',
  arrow: 'M4 12h15M13 6l6 6-6 6',
  chevronDown: 'M6 9l6 6 6-6',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',
  list: 'M4 6h16M4 12h16M4 18h16',
  flag: 'M5 21V4h9l-1 3h6l-1.5 4L19 15h-6l-1-3H5',
  link: 'M9.5 14.5l5-5M7 12l-2 2a3.5 3.5 0 0 0 5 5l2-2M17 12l2-2a3.5 3.5 0 0 0-5-5l-2 2',
  logout: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9',
  archive: 'M4 7h16v13H4zM3 3h18v4H3zM9 11h6',
  alert: 'M12 4l9 16H3zM12 10v4M12 17h.01',
} as const;

export type AppIconName = keyof typeof paths;

export default function AppIcon({ name, size = 16, className = '', style }: {
  name: AppIconName; size?: number; className?: string; style?: CSSProperties;
}) {
  return <svg aria-hidden="true" className={`app-icon ${className}`} width={size} height={size}
    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="square" strokeLinejoin="miter" style={style}><path d={paths[name]} /></svg>;
}
