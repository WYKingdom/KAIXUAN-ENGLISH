/**
 * CET-6 随机词卡数据
 * 数据源：/data/vocabulary.json（也供服务端离线词典兜底）。
 */
let cachePromise = null;

const FALLBACK = [
  {
    word: 'ubiquitous',
    pos: 'adj.',
    meaning: '无处不在的；普遍存在的',
    example: 'Smartphones have become ubiquitous in our daily lives.',
    translation: '智能手机在我们的日常生活中已经无处不在。',
  },
  {
    word: 'paramount',
    pos: 'adj.',
    meaning: '至关重要的',
    example: 'Safety is of paramount importance when organizing a school trip.',
    translation: '组织学校旅行时，安全至关重要。',
  },
];

export async function getVocabulary({ force = false } = {}) {
  if (force) cachePromise = null;
  if (!cachePromise) {
    cachePromise = fetch('/data/vocabulary.json', { cache: 'no-cache' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((data) => (Array.isArray(data) && data.length ? data : FALLBACK))
      .catch((error) => {
        console.warn('[词库] 加载失败，使用内置词条：', error);
        return FALLBACK;
      });
  }
  return cachePromise;
}

/** 随机取一个词，尽量避开上一张。 */
export async function randomVocabulary(excludeWord = '', { force = false } = {}) {
  const list = await getVocabulary({ force });
  if (list.length === 1) return list[0];
  const pool = excludeWord ? list.filter((item) => item.word !== excludeWord) : list;
  return pool[Math.floor(Math.random() * pool.length)] || list[0];
}
