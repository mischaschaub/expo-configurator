/**
 * Nur bei `npm start`: leitet /wp-json-proxy/* an die WordPress-REST-API weiter.
 * Der Browser spricht damit nur noch localhost an (kein Cross-Origin, kein CORS/Preflight für x-fabets-key).
 *
 * In .env.local eintragen:
 *   REACT_APP_WP_API_BASE=/wp-json-proxy
 *
 * Ziel-URL optional überschreiben (Standard fabets.builders):
 *   FABETS_WP_PROXY_TARGET=https://fabets.builders
 */
const { createProxyMiddleware } = require('http-proxy-middleware');

module.exports = function setupProxy(app) {
  const target = (process.env.FABETS_WP_PROXY_TARGET || 'https://fabets.builders').replace(/\/+$/, '');
  app.use(
    '/wp-json-proxy',
    createProxyMiddleware({
      target,
      changeOrigin: true,
      pathRewrite: { '^/wp-json-proxy': '/wp-json' },
    })
  );
};
