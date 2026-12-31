/**
 * 首页 “A Line for Today” 金句数据
 * 内置数据保存在 data/quotes.json；可在首页点“联网扩充”由 DeepSeek 追加。
 */
let cachePromise = null;

export async function getQuotes({ force = false } = {}) {
  if (force) cachePromise = null;
  if (!cachePromise) {
    cachePromise = fetch('/data/quotes.json', { cache: 'no-cache' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
      })
      .then((data) => (Array.isArray(data) ? data.filter((item) => item?.en) : []))
      .catch((error) => {
        console.warn('[金句] 加载失败：', error);
        return [];
      });
  }
  return cachePromise;
}

function dayIndex(length, date = new Date()) {
  if (!length) return 0;
  const start = new Date(date.getFullYear(), 0, 0);
  const day = Math.floor((date - start) / 86400000);
  return Math.abs(day) % length;
}

export function quoteOfDay(quotes) {
  if (!Array.isArray(quotes) || !quotes.length) return null;
  return quotes[dayIndex(quotes.length)];
}

export function randomQuote(quotes, excludeEn = '') {
  if (!Array.isArray(quotes) || !quotes.length) return null;
  const pool = quotes.filter((item) => item.en !== excludeEn);
  return (pool.length ? pool : quotes)[Math.floor(Math.random() * (pool.length || quotes.length))];
}
