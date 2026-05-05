import React, { useState, useEffect, useCallback, useMemo } from 'react';

const plainTextFromHtml = (html) => {
  if (!html) return '';
  return String(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

function PartInfoBadge({ onOpen, compact = false }) {
  const dim = compact ? 'h-4 w-4 min-h-[1rem] min-w-[1rem] text-[8px]' : 'h-5 w-5 min-h-[1.25rem] min-w-[1.25rem] text-[10px]';
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpen?.();
      }}
      className={`absolute top-1 right-1 z-10 flex ${dim} items-center justify-center rounded-full border border-slate-500/85 bg-white font-serif font-bold leading-none text-slate-800 shadow-sm hover:border-sky-500 hover:bg-sky-50 hover:text-sky-900`}
      title="Info"
      aria-label="Information in der Szene anzeigen"
    >
      i
    </button>
  );
}

const PartLibrary = ({
  apiBaseUrl,
  refreshTrigger = 0,
  activePartId = null,
  onRequestInfo = null,
  fabetsMenuEditorMode = false,
  onFabetsMenuEditWpPart = null,
  /** false = kompakte Liste ohne WP-Einleitungstext und ohne lange Netzwerk/CORS-Hinweise */
  showWpIntroCopy = true,
}) => {
  const [parts, setParts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [wpRawCount, setWpRawCount] = useState(0);

  const allowedGlbHosts = useMemo(() => {
    const hosts = new Set(['fabets.builders']);
    try {
      if (apiBaseUrl) {
        const base = new URL(/^https?:\/\//i.test(apiBaseUrl) ? apiBaseUrl : `https://${apiBaseUrl}`);
        hosts.add(base.hostname.replace(/^www\./i, ''));
      }
    } catch (e) {
      /* ignore */
    }
    return hosts;
  }, [apiBaseUrl]);

  const sanitizeGlbUrl = useCallback(
    (rawUrl) => {
      if (!rawUrl) return null;
      const withoutTags = String(rawUrl).replace(/<[^>]*>/g, ' ').trim();
      const decodedEntities = withoutTags
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#039;/gi, "'")
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>');
      const normalized = decodedEntities.trim();

      const candidateMatch = normalized.match(/https?:\/\/[^\s"'<>]+?\.(?:glb|gltf)(?:\?[^\s"'<>]*)?/i);
      const cleanGlbUrl = (candidateMatch ? candidateMatch[0] : normalized).trim();

      let hostname;
      try {
        hostname = new URL(cleanGlbUrl).hostname.replace(/^www\./i, '');
      } catch (e) {
        return null;
      }
      if (!allowedGlbHosts.has(hostname)) return null;
      return /^(https?:\/\/).+\.(glb|gltf)(\?|$)/i.test(cleanGlbUrl) ? cleanGlbUrl : null;
    },
    [allowedGlbHosts]
  );

  const buildProxyGlbUrl = useCallback((cleanGlbUrl) => {
    if (!cleanGlbUrl) return null;
    return `https://fabets.builders/glb-proxy.php?url=${encodeURIComponent(cleanGlbUrl)}`;
  }, []);

  const resolveLoadUrl = useCallback(
    (cleanGlbUrl) => {
      if (cleanGlbUrl.startsWith('https://fabets.builders/')) {
        return buildProxyGlbUrl(cleanGlbUrl);
      }
      return cleanGlbUrl;
    },
    [buildProxyGlbUrl]
  );

  const fetchParts = useCallback(async () => {
    if (!apiBaseUrl) {
      setError('WordPress-Konfiguration fehlt');
      setLoading(false);
      setWpRawCount(0);
      return;
    }

    setLoading(true);
    try {
      const fetchUrl = `${apiBaseUrl}/fabets/v1/parts?_t=${new Date().getTime()}`;
      const response = await fetch(fetchUrl, {
        cache: 'no-store',
      });

      if (!response.ok) {
        throw new Error(`API-Fehler: ${response.status}`);
      }

      const payload = await response.json();
      const incoming = Array.isArray(payload?.items) ? payload.items : [];
      setWpRawCount(incoming.length);
      const partsData = incoming
        .map((part) => ({
          id: part.id,
          name: part.name || 'Unbenanntes Teil',
          description: part.description || '',
          thumbnail: part.thumbnail || '/default-part.jpg',
          glbUrl: sanitizeGlbUrl(part.glbUrl),
          modelType: part.modelType || 'library_part',
        }))
        .filter((part) => part.glbUrl || fabetsMenuEditorMode);

      setParts(partsData);
      setError(null);
      console.log(`✓ ${partsData.length} 3D-Bauteile geladen`);
    } catch (err) {
      console.error('Fehler beim Laden der 3D-Bauteile:', err);
      const raw = String(err?.message || err || '');
      const isNetwork =
        /failed to fetch|networkerror|load failed|network request failed/i.test(raw) || err?.name === 'TypeError';
      setError(
        isNetwork
          ? 'WordPress-API nicht erreichbar (Netzwerk/CORS). Lokal: in .env.local z.B. REACT_APP_WP_API_BASE=/wp-json-proxy eintragen, CRA neu starten (setupProxy.js). Auf der Live-Domain: CORS im Fabets-Plugin prüfen. Hinweis: „Lokale Props“ und Szene funktionieren ohne WP-Liste.'
          : `Fehler: ${raw || 'Unbekannt'}`
      );
      setParts([]);
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, sanitizeGlbUrl, fabetsMenuEditorMode]);

  useEffect(() => {
    fetchParts();
  }, [fetchParts]);

  useEffect(() => {
    if (refreshTrigger) {
      fetchParts();
    }
  }, [refreshTrigger, fetchParts]);

  useEffect(() => {
    const handleRefresh = () => {
      fetchParts();
    };

    window.addEventListener('refreshPropsLibrary', handleRefresh);

    return () => window.removeEventListener('refreshPropsLibrary', handleRefresh);
  }, [fetchParts]);

  const handlePartClick = (part) => {
    if (fabetsMenuEditorMode && onFabetsMenuEditWpPart) {
      onFabetsMenuEditWpPart(part);
      return;
    }
    const cleanGlbUrl = sanitizeGlbUrl(part.glbUrl);
    if (!cleanGlbUrl) return;
    const finalUrl = resolveLoadUrl(cleanGlbUrl);
    if (!finalUrl) return;

    window.dispatchEvent(
      new CustomEvent('addBauteilToScene', {
        detail: {
          glbUrl: finalUrl,
          name: part.name,
          id: part.id,
          modelId: part.id,
          sourceMenuId: part.id,
        },
      })
    );
  };

  return (
    <div className="flex flex-col h-full">
      {showWpIntroCopy && (
        <p className="text-[10px] text-slate-500 mb-3 leading-snug">
          Veröffentlichte WP-Posts der Parts-Kategorie: GLB unter <span className="text-slate-400">fabets.builders</span> oder unter derselben Domain wie diese WordPress-Installation (z.&nbsp;B. Medienbibliothek nach Upload).
          Unter Projects kannst du mit API-Key ein Prop direkt veröffentlichen; die Kommentarmaske landet im Beitragstext.
        </p>
      )}

      {loading && (
        <div className="text-xs text-slate-400">Lade Bauteile...</div>
      )}

      {error &&
        !(
          !showWpIntroCopy &&
          error.includes('WordPress-API nicht erreichbar')
        ) && (
        <div
          className={`text-xs p-2 rounded mb-3 border leading-snug ${
            error.includes('WordPress-API nicht erreichbar')
              ? 'text-amber-100 bg-amber-950/40 border-amber-600/35'
              : 'text-red-400 bg-red-900/20 border-red-500/20'
          }`}
        >
          {error}
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        {parts.length === 0 && !loading && !error && (
          <div className="text-xs text-slate-500 space-y-2">
            <div>Keine 3D-Bauteile in dieser Liste (nach Filter).</div>
            {wpRawCount > 0 && (
              <div className="text-amber-400/90 bg-amber-950/30 border border-amber-800/40 p-2 rounded">
                WordPress liefert {wpRawCount} Eintrag(e), aber keine freigegebene GLB-URL (fabets.builders oder diese WP-Domain). Prüfe Meta <code className="text-[10px]">glb_url</code> oder einen .glb/.gltf-Link im Beitragstext.
              </div>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          {parts.map((part) => {
            const descPlain = plainTextFromHtml(part.description);
            return (
            <button
              key={part.id}
              type="button"
              onClick={() => handlePartClick(part)}
              draggable={false}
              onDragStart={(event) => event.preventDefault()}
              className={`relative w-full text-left bg-transparent shadow-none p-0 m-0 transition-all group rounded border overflow-hidden ${String(activePartId) === String(part.id) ? 'border-cyan-300 ring-2 ring-cyan-200/70' : fabetsMenuEditorMode ? 'border-violet-300/60 hover:border-violet-400' : 'border-transparent hover:border-slate-300/70'}`}
              aria-label={part.name}
            >
              <PartInfoBadge
                onOpen={() =>
                  onRequestInfo?.({
                    title: part.name || 'Bauteil',
                    body: descPlain || 'Keine Beschreibung im WordPress-Beitrag.',
                    thumbnail: part.thumbnail || '/default-part.jpg',
                  })
                }
              />
              <div className="w-full aspect-square bg-slate-900/40 overflow-hidden relative">
                <img
                  src={part.thumbnail}
                  alt=""
                  className="w-full h-full object-contain"
                />
                <div className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 ring-2 ring-inset ring-sky-400/70" />
              </div>
            </button>
            );
          })}
        </div>
      </div>

    </div>
  );
};

export default PartLibrary;
