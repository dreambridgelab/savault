/**
 * Use the configured proxy when present; a fresh installation connects directly.
 */
const { fetch: undiciFetch, ProxyAgent, setGlobalDispatcher, getGlobalDispatcher, Agent } = require('undici');

let configured = false;

function resolveProxyUrl() {
  return (
    process.env.SAVAULT_HTTPS_PROXY ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    ''
  );
}

function ensureProxyFetch() {
  if (configured) return undiciFetch;
  const proxyUrl = resolveProxyUrl();
  if (proxyUrl && proxyUrl !== 'direct' && proxyUrl !== 'none') {
    setGlobalDispatcher(new ProxyAgent(proxyUrl));
  } else {
    setGlobalDispatcher(new Agent());
  }
  configured = true;
  return undiciFetch;
}

async function netFetch(url, options) {
  const f = ensureProxyFetch();
  return f(url, options);
}

module.exports = { netFetch, ensureProxyFetch, resolveProxyUrl };
