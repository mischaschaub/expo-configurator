/**
 * UI-Oberflächen — Farben aus CSS-Variablen (data-fabets-theme), siehe src/theme/fabets-themes.css.
 * Stitch-/Design-Varianten: Theme-Token ergänzen, nicht Studio.js verdoppeln.
 */
export const studioUi = {
  shellBg: 'bg-[var(--fabets-app-bg)]',
  viewportBg: 'bg-[var(--fabets-viewport-bg)]',
  shellText: 'text-[var(--fabets-on-surface)] font-sans',

  navRail:
    'bg-[var(--fabets-panel)] border-r border-[var(--fabets-border)] shadow-sm text-[var(--fabets-nav-muted)]',
  navRailTabActive:
    'bg-[var(--fabets-nav-active-bg)] text-[var(--fabets-nav-active-text)] border-l-[3px] border-[var(--fabets-nav-active-border)]',
  navRailTabIdle: 'hover:bg-[var(--fabets-viewport-bg)] hover:text-[var(--fabets-on-surface)]',

  card:
    'rounded-lg border border-[var(--fabets-border)] bg-[var(--fabets-panel)] shadow-sm transition-colors hover:border-[var(--fabets-card-hover-border)]',
  statCard:
    'rounded-lg border border-[var(--fabets-border)] bg-[var(--fabets-panel)] p-5 shadow-sm transition-colors hover:border-[var(--fabets-card-hover-border)]',
  insetList:
    'mb-3 p-3 bg-[var(--fabets-panel)] border border-[var(--fabets-border)] rounded-lg',

  sectionLabel: 'font-section-header text-section-header text-[var(--fabets-on-surface-variant)] uppercase',
  helperText: 'font-helper-text text-helper-text',

  field:
    'w-full rounded-md border border-[var(--fabets-border)] bg-[var(--fabets-panel)] px-3 py-2 font-body-main text-body-main text-[var(--fabets-on-surface)] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-400',

  btnSecondary:
    'rounded-md border border-[var(--fabets-border)] bg-[var(--fabets-panel)] px-3 py-2 text-[11px] font-semibold text-slate-600 transition-all hover:border-sky-300 hover:text-sky-700',

  panelBody: 'px-container-padding-lg py-container-padding-lg',
};
