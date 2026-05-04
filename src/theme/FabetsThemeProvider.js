import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { DEFAULT_FABETS_THEME_ID, FABETS_THEME_STORAGE_KEY, FABETS_THEMES } from './fabetsThemeIds';

const FabetsThemeContext = createContext(null);

function readStoredThemeId() {
  try {
    const v = localStorage.getItem(FABETS_THEME_STORAGE_KEY);
    if (v && FABETS_THEMES.some((t) => t.id === v)) return v;
  } catch (e) {
    /* ignore */
  }
  return DEFAULT_FABETS_THEME_ID;
}

/**
 * Setzt data-fabets-theme am <html> — Farben kommen aus src/theme/fabets-themes.css (CSS-Variablen).
 */
export function FabetsThemeProvider({ children }) {
  const [themeId, setThemeIdState] = useState(readStoredThemeId);

  const setThemeId = useCallback((id) => {
    if (!FABETS_THEMES.some((t) => t.id === id)) return;
    setThemeIdState(id);
    try {
      localStorage.setItem(FABETS_THEME_STORAGE_KEY, id);
    } catch (e) {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-fabets-theme', themeId);
  }, [themeId]);

  const value = useMemo(
    () => ({
      themeId,
      setThemeId,
      themes: FABETS_THEMES,
    }),
    [themeId, setThemeId]
  );

  return <FabetsThemeContext.Provider value={value}>{children}</FabetsThemeContext.Provider>;
}

export function useFabetsTheme() {
  const ctx = useContext(FabetsThemeContext);
  if (ctx) return ctx;
  return {
    themeId: DEFAULT_FABETS_THEME_ID,
    setThemeId: () => {},
    themes: FABETS_THEMES,
  };
}
