export type SurfaceTheme = 'dark' | 'oled' | 'light';
export type AccentId = 'indigo' | 'cyan' | 'emerald' | 'amber' | 'rose' | 'sky';
export type DensityMode = 'comfortable' | 'compact';

export const ACCENTS: {
  id: AccentId;
  label: string;
  swatch: string;
  secondary: string;
}[] = [
  { id: 'indigo', label: 'Indigo', swatch: '#6366f1', secondary: '#22d3ee' },
  { id: 'cyan', label: 'Cyan', swatch: '#22d3ee', secondary: '#34d399' },
  { id: 'emerald', label: 'Emerald', swatch: '#10b981', secondary: '#38bdf8' },
  { id: 'sky', label: 'Ocean', swatch: '#38bdf8', secondary: '#818cf8' },
  { id: 'amber', label: 'Amber', swatch: '#f59e0b', secondary: '#fb7185' },
  { id: 'rose', label: 'Rose', swatch: '#f43f5e', secondary: '#a78bfa' },
];

export const SURFACES: { id: SurfaceTheme; label: string; preview: string }[] = [
  { id: 'dark', label: 'Slate Dark', preview: '#0b0e16' },
  { id: 'oled', label: 'Midnight OLED', preview: '#000000' },
  { id: 'light', label: 'Pearl Light', preview: '#f4f6fa' },
];

const SURFACE_META_BG: Record<SurfaceTheme, string> = {
  dark: '#0b0e16',
  oled: '#000000',
  light: '#f4f6fa',
};

export function loadSurface(): SurfaceTheme {
  try {
    const saved = localStorage.getItem('nexus_theme');
    if (saved === 'light' || saved === 'oled' || saved === 'dark') return saved;
  } catch {
    // ignore storage errors
  }
  return 'dark';
}

export function loadAccent(): AccentId {
  try {
    const saved = localStorage.getItem('nexus_accent') as AccentId | null;
    if (saved && ACCENTS.some((a) => a.id === saved)) return saved;
  } catch {
    // ignore storage errors
  }
  return 'indigo';
}

export function loadDensity(): DensityMode {
  try {
    return localStorage.getItem('nexus_density') === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

export function applyTheme({
  surface,
  accent,
  density,
}: {
  surface: SurfaceTheme;
  accent: AccentId;
  density: DensityMode;
}) {
  const root = document.documentElement;
  root.dataset.theme = surface;
  root.dataset.accent = accent;
  root.dataset.density = density;
  root.classList.toggle('light', surface === 'light');
  root.classList.toggle('dark', surface !== 'light');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', SURFACE_META_BG[surface]);
  try {
    localStorage.setItem('nexus_theme', surface);
    localStorage.setItem('nexus_accent', accent);
    localStorage.setItem('nexus_density', density);
  } catch {
    // ignore storage errors
  }
}
