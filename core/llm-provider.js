'use strict';
const local = require('./local-config');
const { requirePro } = require('./license');

const providers = Object.freeze({
  offline: { model: 'extractive', endpoint: '' },
  openai: { model: 'gpt-4o-mini', endpoint: 'https://api.openai.com/v1' },
  anthropic: { model: 'claude-haiku-4-5-20251001', endpoint: 'https://api.anthropic.com/v1' },
  openrouter: { model: 'openai/gpt-4o-mini', endpoint: 'https://openrouter.ai/api/v1' },
  gemini: { model: 'gemini-2.5-flash', endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  ollama: { model: 'llama3.2', endpoint: 'http://127.0.0.1:11434/v1' },
  compatible: { model: '', endpoint: '' },
  hosted: { model: '', endpoint: '' }
});
function validateEndpoint(value) {
  const url = new URL(value);
  const loopback = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) {
    throw new Error('Use an HTTPS endpoint or a loopback server on this device.');
  }
  return url.toString().replace(/\/$/, '');
}
function record() { return local.read('providers.json', { active: 'offline', configs: {} }); }
function settings() {
  const saved = record();
  const provider = saved.active;
  const conf = saved.configs[provider] || {};
  return { provider, model: conf.model || providers[provider].model, endpoint: conf.endpoint || providers[provider].endpoint, hasApiKey: Boolean(conf.apiKey) };
}
function configure(input) {
  requirePro();
  const saved = record();
  const provider = String(input.provider || saved.active).toLowerCase();
  if (!Object.hasOwn(providers, provider)) throw new Error('Choose a supported model provider.');
  const conf = { ...saved.configs[provider] };
  if (input.model !== undefined) conf.model = String(input.model).trim();
  if (input.endpoint !== undefined && input.endpoint !== '') {
    const next = validateEndpoint(input.endpoint);
    const preset = providers[provider].endpoint;
    if (preset && next !== preset) throw new Error('Choose Compatible to connect a custom endpoint.');
    if (next !== conf.endpoint && next !== preset) delete conf.apiKey;
    conf.endpoint = next;
  }
  if (input.apiKey !== undefined) conf.apiKey = String(input.apiKey).trim();
  saved.active = provider;
  saved.configs[provider] = conf;
  local.write('providers.json', saved);
  return settings();
}
async function complete(prompt, options = {}) {
  requirePro();
  const saved = record();
  const { provider, model, endpoint } = settings();
  if (!prompt || typeof prompt !== 'string') throw new Error('A text prompt is required.');
  if (provider === 'offline') {
    if (typeof options.offline === 'function') return String(await options.offline(prompt));
    const text = String(options.evidence || prompt).split(/\s*(?:\n+|(?<=[.!?])\s+)\s*/).map(s => s.trim()).filter(Boolean);
    return [...new Set(text)].slice(0, 4).join('\n').slice(0, 2400);
  }
  if (!endpoint || !model) throw new Error('Set the model and endpoint before starting this provider.');
  const key = (saved.configs[provider] || {}).apiKey;
  if (provider !== 'ollama' && !key) throw new Error('Enter your API key in Destinations & BYOK Settings.');
  const anthropic = provider === 'anthropic';
  const headers = { 'Content-Type': 'application/json' };
  if (anthropic) Object.assign(headers, { 'x-api-key': key, 'anthropic-version': '2023-06-01' });
  else if (key) headers.Authorization = 'Bearer ' + key;
  const request = { model, max_tokens: 1600, messages: [{ role: 'user', content: prompt }] };
  const transport = options.fetch || globalThis.fetch;
  const response = await transport(validateEndpoint(endpoint) + (anthropic ? '/messages' : '/chat/completions'), {
    method: 'POST', redirect: 'error', headers, body: JSON.stringify(request), signal: AbortSignal.timeout(90000)
  });
  if (!response.ok) throw new Error('The model provider returned HTTP ' + response.status + '. Check your model, key and provider account.');
  const data = await response.json();
  const result = anthropic ? data.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') : data.choices?.[0]?.message?.content;
  if (typeof result !== 'string' || !result.trim()) throw new Error('The model returned no text.');
  return result.trim();
}
module.exports = { configure, settings, complete, providers };
