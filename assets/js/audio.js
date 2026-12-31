/**
 * 背景音乐管理器（歌单版）
 * ------------------------------------------------------------
 * 音频文件保存在浏览器 IndexedDB（不是 localStorage，避免超大 Base64）。
 * 支持多首音频、底部播放器、歌单、顺序 / 单曲 / 随机播放。
 */
const DB_NAME = 'kaixuan-media';
const DB_VERSION = 2;
const STORE_NAME = 'files';
const LEGACY_TRACK_KEY = 'bgm';
const LIBRARY_KEY = 'playlist';
const ORDER_KEY = 'kaixuan.musicOrder';
const CURRENT_KEY = 'kaixuan.musicCurrent';

function openDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('当前浏览器不支持 IndexedDB，无法保存背景音乐'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('音乐数据库打开失败'));
  });
}

async function dbGet(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
    tx.oncomplete = () => db.close();
  });
}

async function dbPut(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDelete(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

function makeTrackId() {
  return `track-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function validateAudioFile(file) {
  if (!file) throw new Error('请选择音频文件');
  if (!file.type.startsWith('audio/') && !/\.(mp3|m4a|wav|ogg|aac|flac)$/i.test(file.name)) {
    throw new Error('请上传音频文件（MP3 / M4A / WAV 等）');
  }
  if (file.size > 40 * 1024 * 1024) throw new Error('单个音频文件不能超过 40 MB');
}

class AudioManager {
  constructor() {
    this.audio = new Audio();
    this.audio.loop = false;
    this.audio.preload = 'metadata';
    this.audio.volume = 0.45;
    this.tracks = [];
    this.currentIndex = -1;
    this.order = ['sequence', 'repeat', 'shuffle'].includes(localStorage.getItem(ORDER_KEY))
      ? localStorage.getItem(ORDER_KEY)
      : 'sequence';
    this.listeners = new Set();
    this.ready = this.init();

    const notify = () => this.emit();
    this.audio.addEventListener('play', notify);
    this.audio.addEventListener('pause', notify);
    this.audio.addEventListener('ended', () => this.handleEnded());
    this.audio.addEventListener('error', () => {
      if (this.track) this.emit({ error: '音频无法播放，请换一个 MP3 / M4A / WAV 文件' });
    });
  }

  get track() {
    return this.tracks[this.currentIndex] || null;
  }

  makePlayable(record) {
    const blob = record.blob instanceof Blob ? record.blob : new Blob([record.blob], { type: record.type || 'audio/mpeg' });
    return {
      id: record.id || makeTrackId(),
      name: record.name || '未命名音频',
      size: Number(record.size) || blob.size,
      type: record.type || blob.type || 'audio/mpeg',
      savedAt: Number(record.savedAt) || Date.now(),
      blob,
      url: URL.createObjectURL(blob),
    };
  }

  revokeUrls() {
    for (const track of this.tracks) {
      if (track.url) URL.revokeObjectURL(track.url);
    }
  }

  setLibrary(records, currentId = '', notify = true) {
    this.revokeUrls();
    this.tracks = (records || []).map((record) => this.makePlayable(record));
    let index = this.tracks.findIndex((track) => track.id === currentId);
    if (index < 0) index = this.tracks.length ? 0 : -1;
    this.currentIndex = index;
    this.loadCurrent({ autoplay: false });
    if (this.track) localStorage.setItem(CURRENT_KEY, this.track.id);
    if (notify) this.emit();
  }

  loadCurrent({ autoplay = false } = {}) {
    if (!this.track) {
      this.audio.removeAttribute('src');
      this.audio.load();
      return;
    }
    this.audio.src = this.track.url;
    this.audio.load();
    if (autoplay) this.audio.play().catch(() => {});
  }

  async init() {
    try {
      const library = await dbGet(LIBRARY_KEY);
      if (library?.tracks?.length) {
        this.setLibrary(library.tracks, localStorage.getItem(CURRENT_KEY) || library.currentId || '', false);
        return this;
      }
      // 兼容旧版单曲音乐。
      const legacy = await dbGet(LEGACY_TRACK_KEY);
      if (legacy?.blob) {
        const migrated = { ...legacy, id: makeTrackId() };
        this.setLibrary([migrated], migrated.id, false);
        await this.saveLibrary();
        await dbDelete(LEGACY_TRACK_KEY);
      }
    } catch (error) {
      console.warn('[背景音乐] 恢复失败：', error);
    }
    return this;
  }

  async saveLibrary() {
    const tracks = this.tracks.map((track) => ({
      id: track.id,
      name: track.name,
      size: track.size,
      type: track.type,
      savedAt: track.savedAt,
      blob: track.blob,
    }));
    await dbPut(LIBRARY_KEY, { tracks, currentId: this.track?.id || '' });
  }

  async addTracks(files) {
    const list = [...(files || [])];
    if (!list.length) throw new Error('请选择音频文件');
    list.forEach(validateAudioFile);
    const wasEmpty = !this.tracks.length;
    const added = list.map((file) => {
      const record = {
        id: makeTrackId(),
        name: file.name,
        size: file.size,
        type: file.type || 'audio/mpeg',
        savedAt: Date.now(),
        blob: file,
      };
      this.tracks.push(this.makePlayable(record));
      return record;
    });
    if (wasEmpty) this.currentIndex = 0;
    this.loadCurrent({ autoplay: false });
    await this.saveLibrary();
    this.emit();
    return added;
  }

  async removeTrack(id) {
    const index = this.tracks.findIndex((track) => track.id === id);
    if (index < 0) return;
    const wasCurrent = index === this.currentIndex;
    const [removed] = this.tracks.splice(index, 1);
    if (removed?.url) URL.revokeObjectURL(removed.url);
    if (wasCurrent) {
      this.pause();
      this.currentIndex = Math.min(index, this.tracks.length - 1);
      this.loadCurrent();
    } else if (index < this.currentIndex) {
      this.currentIndex -= 1;
    }
    if (!this.tracks.length) {
      this.currentIndex = -1;
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    if (this.track) localStorage.setItem(CURRENT_KEY, this.track.id);
    await this.saveLibrary();
    this.emit();
  }

  async removeCurrentTrack() {
    if (this.track) await this.removeTrack(this.track.id);
  }

  async playIndex(index) {
    if (index < 0 || index >= this.tracks.length) return;
    this.currentIndex = index;
    localStorage.setItem(CURRENT_KEY, this.track.id);
    this.loadCurrent();
    await this.play();
    await this.saveLibrary();
    this.emit();
  }

  async play() {
    if (!this.track) throw new Error('还没有上传背景音乐');
    try {
      await this.audio.play();
    } catch (error) {
      console.warn('[背景音乐] 播放被拦截：', error);
      throw new Error('浏览器阻止了自动播放，请再点一次播放按钮');
    }
  }

  pause() {
    this.audio.pause();
  }

  toggle() {
    if (this.audio.paused) return this.play();
    this.pause();
    return Promise.resolve();
  }

  async next({ auto = false } = {}) {
    if (!this.tracks.length) return;
    if (this.order === 'repeat' && auto) {
      this.loadCurrent({ autoplay: true });
      return;
    }
    let nextIndex;
    if (this.order === 'shuffle' && this.tracks.length > 1) {
      do {
        nextIndex = Math.floor(Math.random() * this.tracks.length);
      } while (nextIndex === this.currentIndex);
    } else {
      nextIndex = (this.currentIndex + 1) % this.tracks.length;
    }
    this.currentIndex = nextIndex;
    localStorage.setItem(CURRENT_KEY, this.track.id);
    this.loadCurrent();
    try {
      await this.play();
    } catch {
      /* 用户手势限制时保持暂停，等用户点击 */
    }
    await this.saveLibrary();
    this.emit();
  }

  async previous() {
    if (!this.tracks.length) return;
    const nextIndex = (this.currentIndex - 1 + this.tracks.length) % this.tracks.length;
    this.currentIndex = nextIndex;
    localStorage.setItem(CURRENT_KEY, this.track.id);
    this.loadCurrent();
    try {
      await this.play();
    } catch {
      /* ignore */
    }
    await this.saveLibrary();
    this.emit();
  }

  async handleEnded() {
    await this.next({ auto: true });
  }

  setOrder(order) {
    this.order = ['sequence', 'repeat', 'shuffle'].includes(order) ? order : 'sequence';
    localStorage.setItem(ORDER_KEY, this.order);
    this.emit();
  }

  cycleOrder() {
    const orders = ['sequence', 'repeat', 'shuffle'];
    this.setOrder(orders[(orders.indexOf(this.order) + 1) % orders.length]);
    return this.order;
  }

  setVolume(percent) {
    this.audio.volume = Math.min(1, Math.max(0, Number(percent) / 100));
    this.emit();
  }

  getState() {
    return {
      track: this.track,
      tracks: [...this.tracks],
      currentIndex: this.currentIndex,
      playing: this.track ? !this.audio.paused : false,
      volume: Math.round(this.audio.volume * 100),
      order: this.order,
    };
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(extra = {}) {
    const state = { ...this.getState(), ...extra };
    this.listeners.forEach((listener) => {
      try {
        listener(state);
      } catch (error) {
        console.warn('[背景音乐] 订阅回调错误：', error);
      }
    });
  }
}

export const audioManager = new AudioManager();
