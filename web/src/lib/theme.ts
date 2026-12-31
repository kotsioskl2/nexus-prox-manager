export type SurfaceTheme = 'dark' | 'oled' | 'light';
export type AccentId = 'sage' | 'sand' | 'stone' | 'moss' | 'clay' | 'mist';
export type DensityMode = 'comfortable' | 'compact';

export const ACCENTS: {
  id: AccentId;
  label: string;
  swatch: string;
  secondary: string;
}[] = [
  { id: 'sage', label: 'Sage', swatch: '#7fa68a', secondary: '#c7b89c' },
  { id: 'sand', label: 'Sand', swatch: '#c79f74', secondary: '#dfd0b8' },
  { id: 'stone', label: 'Stone', swatch: '#a9aba4', secondary: '#d5d6cf' },
  { id: 'moss', label: 'Moss', swatch: '#6d8f73', secondary: '#a7b88d' },
  { id: 'clay', label: 'Clay', swatch: '#be8070', secondary: '#dfb4a8' },
  { id: 'mist', label: 'Mist', swatch: '#7d98a6', secondary: '#b9c6cc' },
];

export const SURFACES: { id: SurfaceTheme; label: string; preview: string }[] = [
  { id: 'dark', label: 'Warm Dark', preview: '#121312' },
  { id: 'oled', label: 'Carbon', preview: '#050504' },
  { id: 'light', label: 'Warm Paper', preview: '#f6f4ef' },
];

const SURFACE_META_BG: Record<SurfaceTheme, string> = {
  dark: '#121312',
  oled: '#050504',
  light: '#f6f4ef',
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
  return 'sage';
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
