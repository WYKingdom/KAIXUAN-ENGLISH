import test from 'node:test';
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
};
globalThis.window = { dispatchEvent() {} };
globalThis.document = {
  documentElement: { dataset: {}, style: { setProperty() {} } },
  querySelector: () => null,
};

const store = await import('../assets/js/store.js');
const { getAllPlugins } = await import('../assets/js/plugins.js');

test('续写题目概括是插件，旧版独立开关值会自动迁移', () => {
  memory.clear();
  memory.set('kaixuan.settings.v1', JSON.stringify({ historySummary: false, plugins: { ocr: false } }));
  assert.equal(getAllPlugins().some((item) => item.id === 'historySummary' && item.name === '续写题目概括'), true);
  let current = store.getSettings();
  assert.equal(current.historySummary, false);
  assert.equal(current.plugins.historySummary, false);
  current = store.setPluginEnabled('historySummary', true);
  assert.equal(current.historySummary, true);
  assert.equal(current.plugins.historySummary, true);
  current = store.setPluginEnabled('historySummary', false);
  assert.equal(current.historySummary, false);
  assert.equal(current.plugins.historySummary, false);
});
