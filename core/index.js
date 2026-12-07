/**
 * Registry — register providers and targets.
 */

const providers = new Map();
const targets = new Map();

function registerProvider(provider) {
  if (!provider || !provider.id) throw new Error('registerProvider: id required');
  providers.set(provider.id, provider);
  return provider;
}

function registerTarget(target) {
  if (!target || !target.id) throw new Error('registerTarget: id required');
  targets.set(target.id, target);
  return target;
}

function getProvider(id) {
  return providers.get(id) || null;
}

function getTarget(id) {
  return targets.get(id) || null;
}

function listProviders() {
  return [...providers.keys()];
}

function listTargets() {
  return [...targets.keys()];
}

module.exports = {
  registerProvider,
  registerTarget,
  getProvider,
  getTarget,
  listProviders,
  listTargets,
};