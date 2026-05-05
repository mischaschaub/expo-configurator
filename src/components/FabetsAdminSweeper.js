import React, { useState, useEffect, useCallback } from 'react';

const KEY_SESSION = 'fabets_admin_api_key_session';

/**
 * Verstecktes Admin-Overlay: WP-Props + Demos löschen, lokale IndexedDB leeren.
 * Aktiv nur wenn REACT_APP_ENABLE_FABETS_ADMIN_SWEEPER=true.
 * Öffnen: Strg+Shift+Alt+E oder ?fabetsAdmin=1
 */
export default function FabetsAdminSweeper({
  wpApiBaseUrl,
  wpProjectsEndpoint,
  configuredApiKey = '',
  demoProjects = [],
  onRefreshDemos,
  onRefreshParts,
  onClearBaugruppen,
  onClearCustomParts,
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState('wp_parts');
  const [keyInput, setKeyInput] = useState('');
  const [unlockedKey, setUnlockedKey] = useState(() => {
    try {
      return sessionStorage.getItem(KEY_SESSION) || '';
    } catch (e) {
      return '';
    }
  });
  const [unlockError, setUnlockError] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [wpParts, setWpParts] = useState([]);

  const effectiveKey = (unlockedKey || configuredApiKey || '').trim();

  const loadParts = useCallback(async () => {
    if (!wpApiBaseUrl) return;
    const base = /^https?:\/\//i.test(wpApiBaseUrl) ? wpApiBaseUrl : `https://${wpApiBaseUrl}`;
    const res = await fetch(`${base}/fabets/v1/parts`, { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (data?.ok && Array.isArray(data.items)) setWpParts(data.items);
    else setWpParts([]);
  }, [wpApiBaseUrl]);

  useEffect(() => {
    if (!open || tab !== 'wp_parts') return;
    loadParts();
  }, [open, tab, loadParts]);

  useEffect(() => {
    try {
      const p = new URLSearchParams(window.location.search);
      if (p.get('fabetsAdmin') === '1') setOpen(true);
    } catch (e) {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.ctrlKey && e.shiftKey && e.altKey && (e.key === 'e' || e.key === 'E')) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const tryUnlock = async () => {
    setUnlockError('');
    const k = keyInput.trim();
    if (!k || !wpApiBaseUrl) {
      setUnlockError('API-Key und WordPress-Basis-URL nötig.');
      return;
    }
    setBusy(true);
    try {
      const base = /^https?:\/\//i.test(wpApiBaseUrl) ? wpApiBaseUrl : `https://${wpApiBaseUrl}`;
      const res = await fetch(`${base}/fabets/v1/admin/ping`, {
        headers: { 'X-Fabets-Key': k },
        cache: 'no-store',
      });
      if (!res.ok) {
        setUnlockError('Key ungültig oder WP nicht erreichbar.');
        return;
      }
      setUnlockedKey(k);
      try {
        sessionStorage.setItem(KEY_SESSION, k);
      } catch (err) {
        /* ignore */
      }
      setKeyInput('');
      setStatus('Freigabe OK.');
    } catch (err) {
      setUnlockError(String(err.message || err));
    } finally {
      setBusy(false);
    }
  };

  const deleteWpPart = async (id) => {
    if (!effectiveKey || !wpApiBaseUrl) return;
    if (!window.confirm(`WP-Prop (Post ${id}) inkl. Medien wirklich löschen?`)) return;
    setBusy(true);
    setStatus('');
    try {
      const base = /^https?:\/\//i.test(wpApiBaseUrl) ? wpApiBaseUrl : `https://${wpApiBaseUrl}`;
      const res = await fetch(`${base}/fabets/v1/parts/${encodeURIComponent(String(id))}`, {
        method: 'DELETE',
        headers: { 'X-Fabets-Key': effectiveKey },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setStatus('Prop gelöscht.');
      await loadParts();
      onRefreshParts?.();
    } catch (err) {
      setStatus(String(err.message || err));
    } finally {
      setBusy(false);
    }
  };

  const deleteWpDemo = async (id) => {
    if (!effectiveKey || !wpProjectsEndpoint) return;
    if (!window.confirm('Demo-Projekt wirklich löschen?')) return;
    setBusy(true);
    setStatus('');
    try {
      const res = await fetch(`${wpProjectsEndpoint}/${encodeURIComponent(String(id))}`, {
        method: 'DELETE',
        headers: { 'X-Fabets-Key': effectiveKey },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setStatus('Demo gelöscht.');
      await onRefreshDemos?.();
    } catch (err) {
      setStatus(String(err.message || err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  const locked = !effectiveKey;

  return (
    <div
      className="fixed inset-0 z-[500] flex items-center justify-center p-4 bg-[#0f172a]/55"
      role="dialog"
      aria-modal="true"
      aria-label="Fabets Admin"
    >
      <div className="bg-white rounded-lg shadow-xl max-w-lg w-full max-h-[90vh] flex flex-col border border-slate-200 text-slate-800 text-sm">
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <span className="font-semibold text-xs tracking-wide text-slate-500">FABETS ADMIN</span>
          <button
            type="button"
            className="text-slate-400 hover:text-slate-700 text-lg leading-none px-1"
            onClick={() => setOpen(false)}
            aria-label="Schließen"
          >
            ×
          </button>
        </div>

        <div className="px-4 py-3 space-y-3 overflow-y-auto flex-1">
          <p className="text-[11px] text-slate-500 leading-relaxed">
            Nur für Admins. Shortcut: <kbd className="px-1 bg-slate-100 rounded">Strg</kbd>+<kbd className="px-1 bg-slate-100 rounded">Shift</kbd>+<kbd className="px-1 bg-slate-100 rounded">Alt</kbd>+<kbd className="px-1 bg-slate-100 rounded">E</kbd>
            {' · '}
            URL: <code className="text-[10px]">?fabetsAdmin=1</code>
          </p>

          {locked ? (
            <div className="space-y-2">
              <label className="block text-[11px] font-semibold text-slate-500">WordPress API-Key (wie in Fabets USDZ)</label>
              <input
                type="password"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                className="w-full rounded border border-slate-300 px-2 py-1.5 text-sm"
                autoComplete="off"
                placeholder="Key einfügen…"
              />
              {unlockError ? <p className="text-rose-600 text-[11px]">{unlockError}</p> : null}
              <button
                type="button"
                disabled={busy}
                onClick={tryUnlock}
                className="w-full rounded bg-slate-800 text-white py-2 text-xs font-bold tracking-wide disabled:opacity-50"
              >
                FREISCHALTEN
              </button>
            </div>
          ) : (
            <>
              <div className="flex gap-1 flex-wrap text-[10px]">
                {[
                  { id: 'wp_parts', label: 'WP Props' },
                  { id: 'wp_demos', label: 'WP Demos' },
                  { id: 'local_bg', label: 'Lokal Baugruppen' },
                  { id: 'local_props', label: 'Lokal Props' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`px-2 py-1 rounded font-semibold ${tab === t.id ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {tab === 'wp_parts' && (
                <div className="space-y-2 max-h-52 overflow-y-auto">
                  {!wpApiBaseUrl ? (
                    <p className="text-[11px] text-slate-500">Keine WP-URL konfiguriert.</p>
                  ) : wpParts.length === 0 ? (
                    <p className="text-[11px] text-slate-500">Keine Props geladen oder Liste leer.</p>
                  ) : (
                    wpParts.map((p) => (
                      <div key={p.id} className="flex items-center justify-between gap-2 border border-slate-100 rounded px-2 py-1">
                        <span className="truncate text-[11px]">
                          <strong className="font-mono text-slate-600">{p.id}</strong> {p.name}
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => deleteWpPart(p.id)}
                          className="shrink-0 text-rose-600 text-[10px] font-bold hover:underline disabled:opacity-50"
                        >
                          Löschen
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}

              {tab === 'wp_demos' && (
                <div className="space-y-2 max-h-52 overflow-y-auto">
                  {!wpProjectsEndpoint ? (
                    <p className="text-[11px] text-slate-500">Demo-Endpunkt nicht konfiguriert.</p>
                  ) : demoProjects.length === 0 ? (
                    <p className="text-[11px] text-slate-500">Keine Demo-Projekte.</p>
                  ) : (
                    demoProjects.map((d) => (
                      <div key={d.id} className="flex items-center justify-between gap-2 border border-slate-100 rounded px-2 py-1">
                        <span className="truncate text-[11px]">{d.title || d.id}</span>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => deleteWpDemo(d.id)}
                          className="shrink-0 text-rose-600 text-[10px] font-bold hover:underline disabled:opacity-50"
                        >
                          Löschen
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}

              {tab === 'local_bg' && (
                <div className="space-y-2">
                  <p className="text-[11px] text-slate-600">Alle gespeicherten Baugruppen-Kategorien und Module im Browser löschen (IndexedDB).</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (!window.confirm('Alle lokalen Baugruppen unwiderruflich löschen?')) return;
                      setBusy(true);
                      try {
                        await onClearBaugruppen?.();
                        setStatus('Baugruppen-IDB geleert.');
                      } catch (err) {
                        setStatus(String(err.message || err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full rounded border border-rose-300 text-rose-700 py-2 text-xs font-bold hover:bg-rose-50 disabled:opacity-50"
                  >
                    Baugruppen leeren
                  </button>
                </div>
              )}

              {tab === 'local_props' && (
                <div className="space-y-2">
                  <p className="text-[11px] text-slate-600">Lokal hochgeladene Props (IndexedDB) entfernen.</p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      if (!window.confirm('Lokale Props löschen?')) return;
                      setBusy(true);
                      try {
                        await onClearCustomParts?.();
                        setStatus('Lokale Props geleert.');
                      } catch (err) {
                        setStatus(String(err.message || err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="w-full rounded border border-rose-300 text-rose-700 py-2 text-xs font-bold hover:bg-rose-50 disabled:opacity-50"
                  >
                    Lokale Props leeren
                  </button>
                </div>
              )}

              {status ? <p className="text-[11px] text-slate-600 border-t border-slate-100 pt-2">{status}</p> : null}

              <button
                type="button"
                className="text-[10px] text-slate-400 hover:text-slate-600 underline"
                onClick={() => {
                  setUnlockedKey('');
                  try {
                    sessionStorage.removeItem(KEY_SESSION);
                  } catch (e) {
                    /* ignore */
                  }
                  setStatus('');
                }}
              >
                Freigabe widerrufen
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
