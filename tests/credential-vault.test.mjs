import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kx-credential-vault-'));
const cacheFile = path.join(tempDir, 'runtime-cache.json');
const keyFile = path.join(tempDir, 'vault.key');
process.env.KAIXUAN_VAULT_FILE = cacheFile;
process.env.KAIXUAN_VAULT_KEY_FILE = keyFile;
delete process.env.KAIXUAN_VAULT_KEY;

const require = createRequire(import.meta.url);
const vault = require('../lib/credential-vault.js');

after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('API Key 以 AES-GCM 密文保存，缓存字段不含 apiKey 或明文', () => {
  const deepseekKey = 'sk-test-1234567890abcdef';
  const localToken = 'local-secret-token';
  vault.saveSecrets({ deepseek: deepseekKey, local: localToken });

  const raw = fs.readFileSync(cacheFile, 'utf8');
  assert.equal(raw.includes('apiKey'), false);
  assert.equal(raw.includes(deepseekKey), false);
  assert.equal(raw.includes(localToken), false);

  const cache = JSON.parse(raw);
  assert.deepEqual(Object.keys(cache).sort(), ['cursor', 'digest', 'version']);
  assert.match(cache.digest, /^k1\./);
  assert.match(cache.cursor, /^k1\./);
  assert.equal(Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64').length, 32);

  const loaded = vault.loadSecrets();
  assert.equal(loaded.deepseek, deepseekKey);
  assert.equal(loaded.local, localToken);
});

test('局部更新保留另一项，清除只影响对应来源，错位密文无法解密', () => {
  vault.saveSecrets({ local: 'new-local-token' });
  let loaded = vault.loadSecrets();
  assert.equal(loaded.deepseek, 'sk-test-1234567890abcdef');
  assert.equal(loaded.local, 'new-local-token');

  const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  assert.equal(vault.decryptValue(cache.digest, 'local'), '');
  assert.equal(vault.decryptValue(cache.digest, 'deepseek'), 'sk-test-1234567890abcdef');

  vault.saveSecrets({ deepseek: '' });
  loaded = vault.loadSecrets();
  assert.equal(loaded.deepseek, '');
  assert.equal(loaded.local, 'new-local-token');
  const afterClear = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  assert.equal('digest' in afterClear, false);
  assert.equal('cursor' in afterClear, true);
});
