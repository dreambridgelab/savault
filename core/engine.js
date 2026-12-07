/**
 * Sync engine: auth → collections → items → dedupe → render → write
 */

const { dedupeItems } = require('./model');

/**
 * @param {{
 *   provider: object,
 *   target: object,
 *   http: { httpGet: Function, httpPost?: Function },
 *   env?: Record<string,string>,
 *   fs?: object,
 *   outDir?: string,
 *   limit?: number,
 *   collectionIds?: string[],
 * }} opts
 */
async function sync(opts) {
  const { provider, target, http } = opts;
  if (!provider) throw new Error('sync: provider required');
  if (!target) throw new Error('sync: target required');
  if (!http || typeof http.httpGet !== 'function') {
    throw new Error('sync: http.httpGet required');
  }

  const limit = opts.limit != null ? Number(opts.limit) : null;
  const whitelist = Array.isArray(opts.collectionIds) ? opts.collectionIds.map(String) : null;

  const ctx = {
    http,
    env: opts.env || process.env,
    fs: opts.fs || null,
    outDir: opts.outDir || 'out',
    providerId: provider.id,
  };

  if (typeof provider.auth === 'function') {
    await provider.auth(ctx);
  }

  let collections = await provider.listCollections(ctx);
  if (whitelist && whitelist.length) {
    const set = new Set(whitelist);
    collections = (collections || []).filter((c) => set.has(String(c.id)));
  }

  const allItems = [];
  outer: for (const collection of collections || []) {
    const items = await provider.listItems(ctx, collection);
    for (const item of items || []) {
      allItems.push(item);
      if (limit != null && allItems.length >= limit) break outer;
    }
  }

  const unique = dedupeItems(allItems);
  const rendered = unique.map((item) => ({
    item,
    body: target.render(item),
  }));

  const written = await target.write(ctx, rendered);
  return {
    collections: collections || [],
    items: unique,
    files: written || [],
  };
}

module.exports = { sync };
