'use strict';

/**
 * 本地凭据加密缓存
 * ------------------------------------------------------------
 * - 明文 API Key / 本地访问令牌不写入 config.json。
 * - 密文保存在 data/.runtime-cache.json，字段名使用 digest / cursor。
 * - 使用 AES-256-GCM；密钥单独保存在项目目录之外的本机用户目录：
 *   Windows: %LOCALAPPDATA%\kaixuan-english\vault.key
 *   macOS / Linux: $XDG_CONFIG_HOME/kaixuan-english/vault.key 或 ~/.config/kaixuan-english/vault.key
 * - 可用 KAIXUAN_VAULT_KEY_FILE 指定密钥文件位置，或用 KAIXUAN_VAULT_KEY 提供 32 字节密钥。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..');
const TOKEN_PREFIX = 'k1';
const AAD_PREFIX = 'kaixuan-english/runtime-cache/v1/';
const SLOT_FIELDS = Object.freeze({
  deepseek: 'digest',
  local: 'cursor',
});

let cachedKey = null;

function cachePath() {
  return process.env.KAIXUAN_VAULT_FILE
    ? path.resolve(process.env.KAIXUAN_VAULT_FILE)
    : path.join(ROOT, 'data', '.runtime-cache.json');
}

function keyFilePath() {
  if (process.env.KAIXUAN_VAULT_KEY_FILE) return path.resolve(process.env.KAIXUAN_VAULT_KEY_FILE);
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'kaixuan-english', 'vault.key');
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'kaixuan-english', 'vault.key');
}

function decodeEnvKey(raw) {
  const value = String(raw || '').trim();
  const key = /^[0-9a-fA-F]{64}$/.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) {
    throw new Error('KAIXUAN_VAULT_KEY 必须是 32 字节密钥（Base64 或 64 位十六进制）');
  }
  return key;
}

function getKey({ create = false } = {}) {
  if (cachedKey) return cachedKey;
  if (process.env.KAIXUAN_VAULT_KEY) {
    cachedKey = decodeEnvKey(process.env.KAIXUAN_VAULT_KEY);
    return cachedKey;
  }
  const file = keyFilePath();
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error(`无法读取密钥文件 ${file}：${error.message}`);
    }
    if (!create) return null;
    const created = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fs.writeFileSync(file, `${created.toString('base64')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    } catch (writeError) {
      if (writeError.code === 'EEXIST') return getKey({ create: false });
      throw new Error(`无法创建密钥文件 ${file}：${writeError.message}`);
    }
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* 权限收紧失败不阻断保存 */
      }
    }
    cachedKey = created;
    return cachedKey;
  }
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error(`密钥文件 ${file} 内容无效`);
  cachedKey = key;
  return cachedKey;
}

function encryptValue(plain, slot) {
  const key = getKey({ create: true });
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${AAD_PREFIX}${slot}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${TOKEN_PREFIX}.${iv.toString('base64')}.${tag.toString('base64')}.${ciphertext.toString('base64')}`;
}

function decryptValue(token, slot) {
  if (typeof token !== 'string' || !token.trim()) return '';
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) {
    console.warn('[凭据缓存] 密文格式无效，无法解密');
    return '';
  }
  let key;
  try {
    key = getKey({ create: false });
  } catch (error) {
    console.warn(`[凭据缓存] ${error.message}`);
    return '';
  }
  if (!key) {
    console.warn('[凭据缓存] 未找到密钥文件，无法解密已保存的凭据');
    return '';
  }
  try {
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('invalid payload');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(`${AAD_PREFIX}${slot}`, 'utf8'));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    console.warn('[凭据缓存] 解密失败（密钥不匹配或缓存文件已损坏）');
    return '';
  }
}

function readCache({ strict = false } = {}) {
  let raw;
  try {
    raw = fs.readFileSync(cachePath(), 'utf8').replace(/^\uFEFF/, '');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    if (strict) throw new Error(`无法读取凭据缓存：${error.message}`);
    console.warn(`[凭据缓存] 读取失败：${error.message}`);
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    if (strict) throw new Error(`凭据缓存文件格式无效：${error.message}`);
    console.warn('[凭据缓存] 文件格式无效，忽略并继续运行');
    return {};
  }
}

function writeCache(data) {
  const target = cachePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tempPath = `${target}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, target);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(target, 0o600);
    } catch {
      /* 权限收紧失败不阻断保存 */
    }
  }
}

/** 读取并解密所有已保存凭据；缺失、损坏或密钥不匹配的项按空字符串处理。 */
function loadSecrets() {
  const cache = readCache();
  const secrets = {};
  for (const [slot, field] of Object.entries(SLOT_FIELDS)) {
    const token = cache[field];
    secrets[slot] = typeof token === 'string' && token.trim() ? decryptValue(token, slot) : '';
  }
  return secrets;
}

/**
 * 只更新 patch 中出现的字段。非空值加密保存，空字符串/null 会清除该项；
 * 未出现的字段保持原密文不变。
 */
function saveSecrets(patch = {}) {
  const current = readCache({ strict: true });
  const next = { ...current };
  let touched = false;
  for (const [slot, field] of Object.entries(SLOT_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, slot)) continue;
    touched = true;
    const value = String(patch[slot] ?? '').trim();
    if (value) {
      next[field] = encryptValue(value, slot);
    } else {
      delete next[field];
    }
  }
  if (!touched) return;
  next.version = 1;
  writeCache(next);
}

module.exports = {
  cachePath,
  keyFilePath,
  encryptValue,
  decryptValue,
  loadSecrets,
  saveSecrets,
  SLOT_FIELDS,
};
