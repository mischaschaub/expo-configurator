import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { flushSync } from 'react-dom';
import { X } from 'lucide-react';

/**
 * Admin-only modal: bearbeiten/löschen von Menü-Entitäten (Materials, Props, Gruppen, Projekte, Voxel-Menükachel).
 * Lokale Overrides: IndexedDB für Baugruppen; Anzeigenamen Material/Textur; Voxel-Menükachel → localStorage.
 */
export default function FabetsMenuEntityEditor({
  target,
  onClose,
  wpApiBaseUrl,
  wpApiKey,
  onRefreshParts,
  setCatalog,
  setTextureCatalog,
  setCustomLibraryParts,
  setSubgroupCategories,
  setSubgroupModules,
  setDemoProjects,
  handleDeleteSubgroupModule,
  handleDeleteSubgroupCategory,
  wpProjectsEndpoint,
  fetchDemoProjectsFromWp,
  setVoxelBuildMenu,
  persistSubgroupStoresToIdb,
  persistLocalizedMenuLabels,
}) {
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [voxelThumb, setVoxelThumb] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  const baseHeaders = useMemo(() => {
    const h = { 'Content-Type': 'application/json' };
    if (wpApiKey) h['X-Fabets-Key'] = wpApiKey;
    return h;
  }, [wpApiKey]);

  const apiBase = useMemo(() => {
    if (!wpApiBaseUrl) return '';
    return /^https?:\/\//i.test(wpApiBaseUrl) ? wpApiBaseUrl : `https://${wpApiBaseUrl}`;
  }, [wpApiBaseUrl]);

  useEffect(() => {
    setErr('');
    setOk('');
    setBusy(false);
    if (!target) return;
    if (target.kind !== 'voxelBuild') setVoxelThumb('');
    if (target.kind === 'wpPart') {
      setTitle(String(target.part?.name || ''));
      setContent(String(target.part?.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    } else if (target.kind === 'localPart') {
      setTitle(String(target.part?.name || ''));
      setContent(String(target.part?.infoText || ''));
    } else if (target.kind === 'material') {
      setTitle(String(target.item?.name || ''));
      setContent('');
    } else if (target.kind === 'subgroupCat') {
      setTitle(String(target.cat?.name || ''));
      setContent('');
    } else if (target.kind === 'subgroupMod') {
      setTitle(String(target.mod?.name || ''));
      setContent('');
    } else if (target.kind === 'demoProject') {
      setTitle(String(target.demo?.title || ''));
      setContent(String(target.demo?.description || ''));
    } else if (target.kind === 'voxelBuild') {
      setTitle(String(target.current?.title ?? ''));
      setContent(String(target.current?.body ?? ''));
      setVoxelThumb(String(target.current?.thumb ?? ''));
    } else {
      setTitle('');
      setContent('');
    }
  }, [target]);

  const patchWpPart = useCallback(
    async (body) => {
      if (!apiBase || !wpApiKey || !target?.part?.id) throw new Error('WordPress API/Key oder Part-ID fehlt.');
      const id = encodeURIComponent(String(target.part.id));
      const url = `${apiBase}/fabets/v1/parts/${id}`;
      let res = await fetch(url, {
        method: 'PATCH',
        headers: baseHeaders,
        body: JSON.stringify(body),
      });
      /** Manche Hoster liefern auf PATCH 404/405 — identische Route per POST unter …/parts/{id}/update */
      if (res.status === 404 || res.status === 405) {
        res = await fetch(`${url}/update`, {
          method: 'POST',
          headers: baseHeaders,
          body: JSON.stringify(body),
        });
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      return data;
    },
    [apiBase, wpApiKey, target, baseHeaders],
  );

  const deleteWpPart = useCallback(async () => {
    if (!apiBase || !wpApiKey || !target?.part?.id) throw new Error('WordPress API/Key fehlt.');
    const res = await fetch(`${apiBase}/fabets/v1/parts/${encodeURIComponent(String(target.part.id))}`, {
      method: 'DELETE',
      headers: { 'X-Fabets-Key': wpApiKey },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  }, [apiBase, wpApiKey, target]);

  const patchWpProject = useCallback(
    async (body) => {
      if (!apiBase || !wpApiKey || !wpProjectsEndpoint || !target?.demo?.id) throw new Error('WP Projekte nicht konfiguriert.');
      const res = await fetch(`${wpProjectsEndpoint.replace(/\/$/, '')}/${encodeURIComponent(String(target.demo.id))}`, {
        method: 'PATCH',
        headers: baseHeaders,
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      return data;
    },
    [apiBase, wpApiKey, wpProjectsEndpoint, target, baseHeaders],
  );

  const deleteWpProject = useCallback(async () => {
    if (!apiBase || !wpApiKey || !wpProjectsEndpoint || !target?.demo?.id) throw new Error('WP Projekte nicht konfiguriert.');
    const res = await fetch(`${wpProjectsEndpoint.replace(/\/$/, '')}/${encodeURIComponent(String(target.demo.id))}`, {
      method: 'DELETE',
      headers: { 'X-Fabets-Key': wpApiKey },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  }, [apiBase, wpApiKey, wpProjectsEndpoint, target]);

  const save = async () => {
    if (!target) return;
    setBusy(true);
    setErr('');
    setOk('');
    try {
      if (target.kind === 'wpPart') {
        await patchWpPart({ title: title.trim() || undefined, content: content || undefined });
        setOk('WordPress-Bauteil aktualisiert.');
        onRefreshParts?.();
      } else if (target.kind === 'localPart') {
        setCustomLibraryParts((prev) =>
          prev.map((p) =>
            String(p.id) === String(target.part.id) ? { ...p, name: title.trim() || p.name, infoText: content } : p,
          ),
        );
        setOk('Lokales Prop gespeichert.');
      } else if (target.kind === 'material' && target.source === 'catalog') {
        const resolved = (title.trim() || target.item?.name || '').trim();
        persistLocalizedMenuLabels?.({ catalogMaterialId: target.item.id, displayName: resolved });
        setOk('Anzeigename gespeichert (dieses Gerät — bleibt beim nächsten Öffnen erhalten).');
      } else if (target.kind === 'material' && target.source === 'texture') {
        const resolved = (title.trim() || target.item?.name || '').trim();
        persistLocalizedMenuLabels?.({ textureItemId: target.item.id, displayName: resolved });
        setOk('Anzeigename gespeichert (dieses Gerät — bleibt beim nächsten Öffnen erhalten).');
      } else if (target.kind === 'subgroupCat') {
        flushSync(() => {
          setSubgroupCategories((prev) =>
            prev.map((c) => (c.id === target.cat.id ? { ...c, name: title.trim() || c.name } : c)),
          );
        });
        await persistSubgroupStoresToIdb?.();
        setOk('Ordner umbenannt — in diesem Browser gespeichert (IndexedDB).');
      } else if (target.kind === 'subgroupMod') {
        flushSync(() => {
          setSubgroupModules((prev) =>
            prev.map((m) => (m.id === target.mod.id ? { ...m, name: title.trim() || m.name } : m)),
          );
        });
        await persistSubgroupStoresToIdb?.();
        setOk('Modul umbenannt — in diesem Browser gespeichert (IndexedDB).');
      } else if (target.kind === 'demoProject') {
        if (wpProjectsEndpoint && wpApiKey) {
          await patchWpProject({ title: title.trim(), description: content });
          if (fetchDemoProjectsFromWp) await fetchDemoProjectsFromWp();
          setOk('Demo-Projekt (WordPress) aktualisiert.');
        } else if (setDemoProjects) {
          setDemoProjects((prev) =>
            prev.map((d) => (d.id === target.demo.id ? { ...d, title: title.trim(), description: content } : d)),
          );
          setOk('Lokale Demo-Liste aktualisiert.');
        } else {
          setErr('Kein Speicher-Ziel für Demo-Projekt.');
        }
      } else if (target.kind === 'voxelBuild') {
        if (!setVoxelBuildMenu) {
          setErr('Voxel-Menü nicht angebunden.');
        } else {
          const def = target.defaults || {};
          const thumbTrim = voxelThumb.trim();
          setVoxelBuildMenu({
            title: title.trim() || def.title || '',
            body: content,
            thumb: thumbTrim || def.thumb || '',
          });
          setOk('Voxel-Kachel gespeichert (dieser Browser / localStorage).');
        }
      }
    } catch (e) {
      setErr(String(e.message || e));
    } finally {
      setBusy(false);
    }
  };

  const closeIfBackdropDirect = useCallback((e) => {
    /** Nur echte Aktivierung auf der dimmed Area — nicht Bubbling vom Dialog (auch nicht Klick-Ende nach Textauswahl im Titel-Feld über dem Overlay). */
    if (e.target !== e.currentTarget) return;
    onClose?.();
  }, [onClose]);

  if (!target) return null;

  const run = async (fn) => {
    setBusy(true);
    setErr('');
    setOk('');
    try {
      await fn();
      onClose();
    } catch (e) {
      setErr(String(e.message || e));
    } finally {
      setBusy(false);
    }
  };

  const headline =
    target.kind === 'wpPart'
      ? 'WordPress 3D-Bauteil'
      : target.kind === 'localPart'
        ? 'Lokales Prop (dieses Gerät)'
        : target.kind === 'material'
          ? 'Material / Textur'
          : target.kind === 'subgroupCat'
            ? 'Gruppen-Ordner'
            : target.kind === 'subgroupMod'
              ? 'Baugruppen-Modul'
              : target.kind === 'demoProject'
                ? 'Demo-Projekt'
                : target.kind === 'voxelBuild'
                  ? 'Voxel-Rahmen (Menükachel)'
                  : 'Eintrag';

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/45 px-3 py-8"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fabets-menu-editor-title"
      onPointerDown={closeIfBackdropDirect}
    >
      <div className="max-h-[min(90vh,40rem)] w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl flex flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3">
          <h2 id="fabets-menu-editor-title" className="text-sm font-bold text-slate-800">
            Menü-Editor: {headline}
          </h2>
          <button type="button" onClick={onClose} className="rounded-full p-1 text-slate-500 hover:bg-slate-100" aria-label="Schließen">
            <X size={18} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 space-y-3 text-sm text-slate-700">
          {(target.kind === 'wpPart' ||
            target.kind === 'localPart' ||
            target.kind === 'material' ||
            target.kind === 'subgroupCat' ||
            target.kind === 'subgroupMod' ||
            target.kind === 'demoProject' ||
            target.kind === 'voxelBuild') && (
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Name / Titel</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="mt-1 w-full rounded border border-slate-200 p-2 text-sm"
              />
            </label>
          )}

          {(target.kind === 'wpPart' || target.kind === 'localPart' || target.kind === 'demoProject' || target.kind === 'voxelBuild') && (
            <label className="block">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                {target.kind === 'wpPart' ? 'Beitragstext (HTML erlaubt)' : 'Beschreibung / Infotext'}
              </span>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={6}
                className="mt-1 w-full rounded border border-slate-200 p-2 text-sm font-mono text-xs"
              />
            </label>
          )}

          {target.kind === 'wpPart' && (
            <div className="rounded border border-amber-200 bg-amber-50/80 p-2 text-[11px] text-amber-950">
              Entfernen von Vorschaubild oder GLB lässt den Beitrag bestehen (ohne Datei in der Mediathek). Komplett löschen entfernt Beitrag inkl. aller Anhänge.
            </div>
          )}

          {target.kind === 'voxelBuild' && (
            <>
              <label className="block">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Vorschaubild (Dateiname unter <code className="text-[10px]">public/textures/</code> oder https-/data-URL)
                </span>
                <input
                  value={voxelThumb}
                  onChange={(e) => setVoxelThumb(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-200 p-2 text-sm font-mono text-[11px]"
                  placeholder="z. B. voxel-build-menu.png"
                />
              </label>
              <div className="rounded border border-slate-200 bg-slate-50/80 p-2 text-[11px] text-slate-700">
                Wird pro Browser in <strong>localStorage</strong> abgelegt. Beim Speichern mit leerem Bildfeld gilt das Standardbild aus dem Build.
              </div>
            </>
          )}

          {err && <div className="rounded border border-rose-200 bg-rose-50 p-2 text-[12px] text-rose-800">{err}</div>}
          {ok && <div className="rounded border border-emerald-200 bg-emerald-50 p-2 text-[12px] text-emerald-800">{ok}</div>}
        </div>

        <div className="flex flex-col gap-2 border-t border-slate-100 px-4 py-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={save}
              className="rounded-lg bg-slate-900 px-3 py-2 text-[11px] font-bold uppercase tracking-wide text-white disabled:opacity-40"
            >
              Speichern
            </button>
            <button type="button" disabled={busy} onClick={onClose} className="rounded-lg border border-slate-200 px-3 py-2 text-[11px] font-semibold text-slate-600">
              Schließen
            </button>
          </div>

          {target.kind === 'wpPart' && wpApiKey && (
            <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-2">
              <button
                type="button"
                disabled={busy}
                className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900"
                onClick={() =>
                  run(async () => {
                    if (!window.confirm('Vorschaubild (Beitragsbild) am WP-Post unwiderruflich löschen?')) throw new Error('Abgebrochen');
                    await patchWpPart({ remove_thumbnail: true });
                    onRefreshParts?.();
                    setOk('Vorschaubild entfernt.');
                  })
                }
              >
                Nur Vorschaubild löschen
              </button>
              <button
                type="button"
                disabled={busy}
                className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900"
                onClick={() =>
                  run(async () => {
                    if (!window.confirm('GLB in der Mediathek und Meta entfernen? Der WP-Beitrag bleibt bestehen.')) throw new Error('Abgebrochen');
                    await patchWpPart({ remove_glb: true });
                    onRefreshParts?.();
                  })
                }
              >
                Nur GLB löschen
              </button>
              <button
                type="button"
                disabled={busy}
                className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900"
                onClick={() =>
                  run(async () => {
                    if (!window.confirm('Beitragstext und Auszug leeren?')) throw new Error('Abgebrochen');
                    await patchWpPart({ clear_content: true });
                    onRefreshParts?.();
                  })
                }
              >
                Beitragstext leeren
              </button>
              <button
                type="button"
                disabled={busy}
                className="rounded border border-rose-400 bg-rose-50 px-2 py-1.5 text-[10px] font-bold text-rose-800"
                onClick={() =>
                  run(async () => {
                    if (!window.confirm('WP-Bauteil, GLB und Bilder endgültig löschen?')) throw new Error('Abgebrochen');
                    await deleteWpPart();
                    onRefreshParts?.();
                  })
                }
              >
                Eintrag komplett löschen
              </button>
            </div>
          )}

          {target.kind === 'localPart' && (
            <button
              type="button"
              disabled={busy}
              className="w-full rounded border border-rose-300 bg-rose-50 py-2 text-[11px] font-bold text-rose-800"
              onClick={() => {
                if (!window.confirm('Lokales Prop von diesem Gerät löschen (IndexedDB)?')) return;
                setCustomLibraryParts((prev) => prev.filter((p) => String(p.id) !== String(target.part.id)));
                onClose();
              }}
            >
              Lokales Prop löschen
            </button>
          )}

          {target.kind === 'voxelBuild' && setVoxelBuildMenu && (
            <div className="flex flex-col gap-2 border-t border-slate-100 pt-2">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={busy}
                  className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900"
                  onClick={() => setVoxelThumb(String(target.defaults?.thumb || ''))}
                >
                  Vorschaubild auf Standard
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900"
                  onClick={() => setContent('')}
                >
                  Infotext-Feld leeren
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900"
                  onClick={() => {
                    const d = target.defaults || {};
                    setTitle(String(d.title || ''));
                    setContent(String(d.body || ''));
                    setVoxelThumb(String(d.thumb || ''));
                  }}
                >
                  Formular auf Standard füllen
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                className="w-full rounded border border-rose-400 bg-rose-50 py-2 text-[11px] font-bold text-rose-800"
                onClick={() => {
                  if (!window.confirm('Voxel-Kachel vollständig auf Werkseinstellung zurücksetzen und speichern?')) return;
                  const d = target.defaults || {};
                  setVoxelBuildMenu({ ...d });
                  onClose();
                }}
              >
                Alles auf Werkseinstellung (localStorage)
              </button>
            </div>
          )}

          {target.kind === 'material' && (
            <button
              type="button"
              disabled={busy}
              className="w-full rounded border border-rose-300 bg-rose-50 py-2 text-[11px] font-bold text-rose-800"
              onClick={() => {
                if (!window.confirm('Eintrag aus dem aktuellen Menü entfernen (mitgelieferte Daten im Build bleiben; Anzeige-Überschreibung wird gelöscht)?'))
                  return;
                if (target.source === 'catalog') {
                  persistLocalizedMenuLabels?.({ catalogMaterialId: target.item.id, displayName: '' });
                  setCatalog((prev) => ({ ...prev, materials: (prev.materials || []).filter((m) => m.id !== target.item.id) }));
                } else {
                  persistLocalizedMenuLabels?.({ textureItemId: target.item.id, displayName: '' });
                  setTextureCatalog((prev) => ({
                    ...prev,
                    categories: (prev.categories || []).map((c) =>
                      c.id === target.categoryId ? { ...c, items: (c.items || []).filter((it) => it.id !== target.item.id) } : c,
                    ),
                  }));
                }
                onClose();
              }}
            >
              Aus Menü entfernen (diese Ansicht)
            </button>
          )}

          {target.kind === 'subgroupMod' && (
            <button
              type="button"
              disabled={busy}
              className="w-full rounded border border-rose-300 bg-rose-50 py-2 text-[11px] font-bold text-rose-800"
              onClick={() => {
                if (!window.confirm('Modul aus der Gruppen-Library löschen?')) return;
                handleDeleteSubgroupModule?.(target.mod.id);
                onClose();
              }}
            >
              Modul löschen
            </button>
          )}

          {target.kind === 'subgroupCat' && (
            <button
              type="button"
              disabled={busy}
              className="w-full rounded border border-rose-300 bg-rose-50 py-2 text-[11px] font-bold text-rose-800"
              onClick={() => {
                if (!window.confirm('Ordner löschen? Module darin werden mit entfernt.')) return;
                handleDeleteSubgroupCategory?.(target.cat.id);
                onClose();
              }}
            >
              Ordner löschen
            </button>
          )}

          {target.kind === 'demoProject' && (
            <div className="flex flex-wrap gap-2">
              {wpProjectsEndpoint && wpApiKey && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    className="rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[10px] font-semibold text-amber-900"
                    onClick={() =>
                      run(async () => {
                        if (!window.confirm('Vorschaubild-Daten dieses Demo-Eintrags leeren (WP)?')) throw new Error('Abgebrochen');
                        await patchWpProject({ clear_thumbnail: true });
                        await fetchDemoProjectsFromWp?.();
                      })
                    }
                  >
                    Vorschaubild leeren (WP)
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="rounded border border-rose-400 bg-rose-50 px-2 py-1.5 text-[10px] font-bold text-rose-800"
                    onClick={() =>
                      run(async () => {
                        if (!window.confirm('Demo-Projekt endgültig löschen (WP)?')) throw new Error('Abgebrochen');
                        await deleteWpProject();
                        await fetchDemoProjectsFromWp?.();
                      })
                    }
                  >
                    Demo-Projekt löschen (WP)
                  </button>
                </>
              )}
              {!wpProjectsEndpoint && setDemoProjects && (
                <button
                  type="button"
                  disabled={busy}
                  className="w-full rounded border border-rose-300 bg-rose-50 py-2 text-[11px] font-bold text-rose-800"
                  onClick={() => {
                    if (!window.confirm('Lokales Demo-Projekt aus der Liste entfernen?')) return;
                    setDemoProjects((prev) => prev.filter((d) => d.id !== target.demo.id));
                    onClose();
                  }}
                >
                  Aus lokaler Liste entfernen
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
