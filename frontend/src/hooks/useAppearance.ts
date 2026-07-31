import { useCallback, useEffect, useState } from 'react';
import type { Density, Theme } from '../lib/types';

/**
 * Theme and density live on <html> as data attributes, because that is where the tokens
 * are keyed. index.html sets them before first paint; this hook only keeps them in sync
 * with the toggles and persists the choice.
 */

const THEME_KEY = 'catalog.theme';
const DENSITY_KEY = 'catalog.density';

function readAttribute<T extends string>(name: string, fallback: T): T {
  const current = document.documentElement.dataset[name];
  return (current as T) || fallback;
}

function persist(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or a full quota: the session still works, it just does not survive.
  }
}

export function useAppearance() {
  const [theme, setTheme] = useState<Theme>(() => readAttribute<Theme>('theme', 'dark'));
  const [density, setDensity] = useState<Density>(() => readAttribute<Density>('density', 'comfortable'));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    persist(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.density = density;
    persist(DENSITY_KEY, density);
  }, [density]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), []);
  const toggleDensity = useCallback(() => setDensity((d) => (d === 'compact' ? 'comfortable' : 'compact')), []);

  return { theme, density, setTheme, setDensity, toggleTheme, toggleDensity };
}
