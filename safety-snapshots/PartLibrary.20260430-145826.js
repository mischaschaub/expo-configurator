import React, { useState, useEffect, useCallback } from 'react';

const PartLibrary = ({ wpUrl, wpUser, wpPass, refreshTrigger = 0, activePartId = null }) => {
  const [parts, setParts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const WP_PROP_CATEGORY_ID = 38;
  const sanitizeGlbUrl = useCallback((rawUrl) => {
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

    if (!cleanGlbUrl.startsWith('https://fabets.builders/')) return null;
    return /^(https?:\/\/).+\.(glb|gltf)(\?|$)/i.test(cleanGlbUrl) ? cleanGlbUrl : null;
  }, []);
  const buildProxyGlbUrl = useCallback((cleanGlbUrl) => {
    if (!cleanGlbUrl) return null;
    return `https://fabets.builders/glb-proxy.php?url=${encodeURIComponent(cleanGlbUrl)}`;
  }, []);

  const fetchParts = useCallback(async () => {
    if (!wpUrl || !wpUser || !wpPass) {
      setError('WordPress-Konfiguration fehlt');
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const authHeader = 'Basic ' + btoa(wpUser + ':' + wpPass);
      const getMetaValue = (value) => {
        if (Array.isArray(value)) return value[0];
        return value;
      };
      const extractGlbUrl = (post) => {
        const stripHtml = (value) => {
          const html = String(value || '');
          if (typeof window !== 'undefined' && typeof window.DOMParser !== 'undefined') {
            const parser = new window.DOMParser();
            const doc = parser.parseFromString(html, 'text/html');
            return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
          }
          const htmlFree = html.replace(/<[^>]*>/g, ' ');
          return htmlFree.replace(/\s+/g, ' ').trim();
        };
        const meta = post.meta || {};
        const metaCandidates = [
          meta.glb_url,
          meta.glb_file_url,
          meta.part_model_url,
          meta.model_url
        ];
        const fromMeta = metaCandidates
          .map((value) => getMetaValue(value))
          .find((value) => typeof value === 'string' && /\.(glb|gltf)(\?|$)/i.test(value));
        if (fromMeta) return sanitizeGlbUrl(fromMeta);

        const renderedContent = post.content?.rendered || '';
        const plainTextContent = stripHtml(renderedContent);
        return sanitizeGlbUrl(plainTextContent);
      };

      const fetchUrl = `${wpUrl}/posts?categories=${WP_PROP_CATEGORY_ID}&_embed&_t=${new Date().getTime()}`;
      const response = await fetch(fetchUrl, {
        cache: 'no-store',
        headers: {
          'Authorization': authHeader,
        },
      });

      if (!response.ok) {
        throw new Error(`API-Fehler: ${response.status}`);
      }

      const posts = await response.json();

      // Posts sind bereits auf die Props-Kategorie 38 eingeschraenkt.
      const partsData = posts
        .map((post) => {
          const rawTitle = post.title?.rendered || 'Unbenanntes Teil';
          return {
            id: post.id,
            name: rawTitle,
            description: post.excerpt?.rendered || '',
            thumbnail: post._embedded?.['wp:featuredmedia']?.[0]?.source_url || '/default-part.jpg',
            glbUrl: extractGlbUrl(post),
            modelType: post.meta?.model_type || 'library_part',
          };
        })
        .filter((part) => part.glbUrl); // Nur Parts mit gültiger GLB-URL

      setParts(partsData);
      setError(null);
      console.log(`✓ ${partsData.length} 3D-Bauteile geladen`);
    } catch (err) {
      console.error('Fehler beim Laden der 3D-Bauteile:', err);
      setError(`Fehler: ${err.message}`);
      setParts([]);
    } finally {
      setLoading(false);
    }
  }, [wpUrl, wpUser, wpPass, WP_PROP_CATEGORY_ID, sanitizeGlbUrl]);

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
    const cleanGlbUrl = sanitizeGlbUrl(part.glbUrl);
    if (!cleanGlbUrl) return;
    const finalUrl = buildProxyGlbUrl(cleanGlbUrl);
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
      <h3 className="font-bold text-sm tracking-widest text-white mb-4">3D-BAUTEILE</h3>

      {loading && (
        <div className="text-xs text-gray-400">Lade Bauteile...</div>
      )}

      {error && (
        <div className="text-xs text-red-400 bg-red-900/20 border border-red-500/20 p-2 rounded mb-3">
          {error}
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        {parts.length === 0 && !loading && !error && (
          <div className="text-xs text-gray-500">Keine 3D-Bauteile verfügbar.</div>
        )}

        <div className="grid grid-cols-2 gap-4">
          {parts.map((part) => (
            <button
              key={part.id}
              onClick={() => handlePartClick(part)}
              draggable={false}
              onDragStart={(event) => event.preventDefault()}
              className={`w-full text-left bg-transparent shadow-none p-0 m-0 transition-all group rounded border ${String(activePartId) === String(part.id) ? 'border-cyan-300 ring-2 ring-cyan-200/70' : 'border-transparent hover:border-slate-300/70'}`}
              title={part.name}
            >
              <div className="w-full aspect-square bg-transparent overflow-hidden">
                <img
                  src={part.thumbnail}
                  alt={part.name}
                  className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                />
              </div>
            </button>
          ))}
        </div>
      </div>

    </div>
  );
};

export default PartLibrary;
