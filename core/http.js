/**
 * Injectable HTTP hooks — providers never hard-code fetch so tests can mock.
 */
const { netFetch } = require('./net');

async function defaultHttpGet(url, options = {}) {
  const res = await netFetch(url, {
    method: 'GET',
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

async function defaultHttpPost(url, options = {}) {
  const res = await netFetch(url, {
    method: 'POST',
    ...options,
    headers: {
      Accept: 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function createHttp(hooks = {}) {
  return {
    httpGet: typeof hooks.httpGet === 'function' ? hooks.httpGet : defaultHttpGet,
    httpPost: typeof hooks.httpPost === 'function' ? hooks.httpPost : defaultHttpPost,
  };
}

module.exports = {
  defaultHttpGet,
  defaultHttpPost,
  createHttp,
};
