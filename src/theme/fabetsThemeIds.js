/** Verfügbare Erscheinungsbild-Varianten (weitere = nur CSS-Block + Eintrag hier). */
export const FABETS_THEMES = [
  {
    id: 'fabets-stitch',
    label: 'Fabets / Stitch',
    description: 'Helle Oberfläche (#f6fafe), Primary blau — aktueller Standard.',
  },
  {
    id: 'fabets-ember',
    label: 'Ember (warm)',
    description: 'Warme Neutrals, amber Akzente — zweite „Persönlichkeit“ zum Vergleich.',
  },
  {
    id: 'fabets-graphite',
    label: 'Graphite (ruhig)',
    description: 'Kühle Grau-Flächen, dezenter Kontrast.',
  },
];

export const DEFAULT_FABETS_THEME_ID = 'fabets-stitch';

export const FABETS_THEME_STORAGE_KEY = 'fabets.appearance.theme';
