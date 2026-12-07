/** Normalize one provider item. A video may appear in multiple playlists. */
function createItem(partial) {
  if (!partial || typeof partial !== 'object') throw new Error('createItem: partial object required');
  const id = String(partial.id || '').trim();
  const title = String(partial.title || '').trim();
  if (!id) throw new Error('createItem: id required');
  if (!title) throw new Error('createItem: title required');
  const collectionId = String(partial.collectionId || '');
  return {
    id, title, collectionId,
    source: String(partial.source || ''),
    url: String(partial.url || ''),
    description: String(partial.description || ''),
    publishedAt: String(partial.publishedAt || ''),
    collections: collectionId ? [{ id: collectionId, addedAt: String(partial.addedAt || '') }] : [],
    meta: { ...partial.meta },
  };
}

function itemKey(item) {
  return item && item.id ? (item.source ? item.source + ':' : '') + item.id : '';
}

function mergeCollections(previous = [], incoming = []) {
  const byId = new Map(previous.map(entry => [entry.id, entry]));
  for (const entry of incoming) {
    byId.set(entry.id, { id: entry.id, addedAt: entry.addedAt || byId.get(entry.id)?.addedAt || '' });
  }
  return [...byId.values()];
}

function dedupeItems(items) {
  const unique = new Map();
  for (const item of items || []) {
    const key = itemKey(item);
    if (!key) continue;
    const first = unique.get(key);
    if (first) {
      first.collections = mergeCollections(first.collections, item.collections);
      first.publishedAt ||= item.publishedAt;
    } else {
      unique.set(key, { ...item });
    }
  }
  return [...unique.values()];
}

module.exports = { createItem, itemKey, mergeCollections, dedupeItems };
