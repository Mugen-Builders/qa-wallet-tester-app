// Light is the design's Modernist sheet, dark its Nocturne sheet; each is a whole stylesheet, so
// switching swaps the one that is linked (as the prototype does).
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import darkUrl from '../styles/nocturne.css?url';
import lightUrl from '../styles/modernist.css?url';

export type Theme = 'light' | 'dark';
const KEY = 'qaw:theme';

function initial(): Theme {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'light' || stored === 'dark') return stored;
  } catch {
    /* no storage: follow the system */
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(theme: Theme) {
  let link = document.getElementById('theme-css') as HTMLLinkElement | null;
  if (!link) {
    link = document.createElement('link');
    link.id = 'theme-css';
    link.rel = 'stylesheet';
    // before the page's own sheet, which overrides the theme's palette
    document.head.prepend(link);
  }
  const href = theme === 'dark' ? darkUrl : lightUrl;
  if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
}

const ThemeCtx = createContext<{ theme: Theme; setTheme: (t: Theme) => void }>({ theme: 'light', setTheme: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, set] = useState<Theme>(initial);
  useEffect(() => applyTheme(theme), [theme]);
  const setTheme = useCallback((t: Theme) => {
    set(t);
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* the choice lasts for this visit only */
    }
  }, []);
  return <ThemeCtx.Provider value={{ theme, setTheme }}>{children}</ThemeCtx.Provider>;
}

export function useTheme() {
  return useContext(ThemeCtx);
}

export { initial as initialTheme };
