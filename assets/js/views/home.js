/**
 * 首页视图
 * - 随机 CET-6 高级词汇卡（内置 90+，可联网扩充）
 * - A Line for Today 每日金句（内置 40 条，可联网扩充）
 * - 有道词典站内查词（由本地服务端代理，避免跨域）
 */
import { randomVocabulary } from '../vocabulary.js';
import { getQuotes, randomQuote } from '../quotes.js';
import { lookupWord, updateHomeContent } from '../api.js';
import { dictionaryHtml, dictionaryLoadingHtml, dictionaryErrorHtml, bindDictionaryAudio } from '../components.js';
import { addMaterialButtonHtml } from '../material-actions.js';
import { escapeHtml, hydrateIcons, icon, toast, copyText } from '../utils.js';
import { addRecentSearch, getRecentSearches } from '../store.js';
import { getSettings } from '../store.js';

const SUGGESTIONS = ['ubiquitous', 'foster', 'facilitate', 'resilience', 'paramount'];

function setBusy(button, busy, label = '更新中…') {
  if (!button) return;
  if (busy) {
    if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span><span>${escapeHtml(label)}</span>`;
  } else {
    button.disabled = false;
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

function wordCardHtml(word) {
  return `
    <div class="vocab-top">
      <span class="vocab-kicker">RANDOM EXAM VOCABULARY</span>
      <button type="button" class="vocab-refresh" id="refreshWord" aria-label="换一个单词" title="换一个单词">${icon('refresh')}</button>
    </div>
    <h2 class="vocab-word" id="vocabWord">${escapeHtml(word.word)}</h2>
    <div class="vocab-meta">
      <span class="vocab-pos" id="vocabPos">${escapeHtml(word.pos || '')}</span>
      <span class="vocab-level">${escapeHtml(word.exam || 'CET-6')} 考纲词汇 · 写作可用</span>
    </div>
    <p class="vocab-meaning" id="vocabMeaning">${escapeHtml(word.meaning || '')}</p>
    <div class="vocab-example" id="vocabExample">
      <p>${escapeHtml(word.example || '')}</p>
      <span>${escapeHtml(word.translation || '')}</span>
    </div>
    <div class="vocab-actions">
      <button type="button" class="vocab-copy" id="copyWord">${icon('copy')}复制单词</button>
      ${addMaterialButtonHtml(word.word || '', {
        meaning: word.meaning || '',
        context: `首页随机 ${word.exam || 'CET-6'} 词汇`,
        label: '加入素材',
        className: 'vocab-copy',
      })}
    </div>
  `;
}

function quoteCardHtml(quote) {
  if (!quote) {
    return `
      <span class="eyebrow">A LINE FOR TODAY</span>
      <p class="quote-en">“The art of writing is the art of discovering what you believe.”</p>
      <p class="quote-zh">写作的艺术，是发现自己真正相信什么。— Gustave Flaubert</p>
      <div class="quote-actions">
        <button type="button" class="vocab-copy" data-action="update-quotes">${icon('download')}联网扩充语录</button>
      </div>`;
  }
  return `
    <span class="eyebrow">A LINE FOR TODAY</span>
    <p class="quote-en">“${escapeHtml(quote.en)}”</p>
    <p class="quote-zh">${escapeHtml(quote.zh || '')}</p>
    <p class="quote-author">— ${escapeHtml(quote.author || 'Unknown')}</p>
    <div class="quote-actions">
      <button type="button" class="vocab-copy" data-action="quote-next">${icon('refresh')}换一句</button>
      ${addMaterialButtonHtml(quote.en || '', {
        meaning: quote.zh || '',
        context: '首页 · A Line for Today',
        label: '加入素材',
        className: 'vocab-copy',
      })}
      <button type="button" class="vocab-copy" data-action="update-quotes" title="用当前 AI 模型联网扩充金句库">${icon('download')}联网扩充</button>
    </div>
  `;
}

function quickLinksHtml() {
  return `
    <section class="side-card">
      <h3>从哪里开始？</h3>
      <p>把今天的一篇作文交给 AI 老师，或者用一道小题热身。</p>
      <div class="quick-links">
        <a class="quick-link" href="#/grade">
          <span class="ql-ico">${icon('pen')}</span>
          <span class="ql-text"><strong>作文批改</strong><span>应用文 / 读后续写 · 逐句标注</span></span>
        </a>
        <a class="quick-link" href="#/practice/sentence">
          <span class="ql-ico">${icon('sparkles')}</span>
          <span class="ql-text"><strong>单句练习</strong><span>一分钟写一句，立刻得到反馈</span></span>
        </a>
        <a class="quick-link" href="#/practice/material">
          <span class="ql-ico">${icon('layers')}</span>
          <span class="ql-text"><strong>素材积累</strong><span>收藏、分组、反复回看的好表达</span></span>
        </a>
      </div>
    </section>
  `;
}

export async function mount(root, ctx) {
  const [initialWord, initialQuotes] = await Promise.all([randomVocabulary(), getQuotes()]);
  const examplesOn = ctx.isPluginEnabled('examples');
  const dictionaryOn = ctx.isPluginEnabled('dictionary');
  const recent = getRecentSearches();
  let currentWord = initialWord;
  let quotes = initialQuotes;
  let currentQuote = randomQuote(quotes, sessionStorage.getItem('kaixuan.lastQuoteEn') || '');
  if (currentQuote?.en) sessionStorage.setItem('kaixuan.lastQuoteEn', currentQuote.en);

  root.innerHTML = `
    <div class="page home-page">
      <section class="home-hero">
        <div class="hero-copy">
          <span class="eyebrow">GAOKAO ENGLISH STUDIO</span>
          <h1>把每一次落笔，<br>都写成<em>凯旋</em>。</h1>
          <p>高考英语作文 AI 批改、读后续写专项训练、CET-6 高级词汇与有道词典。你的每一次修改，都应该被看见。</p>
          <div class="hero-actions">
            <a class="btn btn-primary btn-lg" href="#/grade">${icon('pen')}开始批改作文</a>
            <a class="btn btn-ghost btn-lg" href="#/practice">${icon('book')}进入练习区</a>
          </div>
          <div class="hero-trust">
            <span>${icon('target')}高考评分标准</span>
    <span>${icon('sparkles')}AI 逐句批改</span>
            <span>${icon('book')}有道词典检索</span>
          </div>
        </div>
        <aside class="vocab-card" id="vocabCard" data-hover-lookup aria-label="随机 CET-6 词汇" aria-live="polite">
          ${wordCardHtml(initialWord)}
        </aside>
      </section>

      <div class="home-lower">
        <section class="dictionary-panel" aria-labelledby="dictTitle">
          <div class="dict-head">
            <div>
              <span class="eyebrow">DICTIONARY</span>
              <h2 id="dictTitle">有道词典 · 即查即用</h2>
              <p>查询单词释义、音标、短语与双语例句，结果直接显示在这里。</p>
            </div>
            <span class="dict-source-tag">POWERED BY YOUDAO</span>
          </div>
          ${
            dictionaryOn
              ? `
              <form class="search-form" id="dictForm" role="search">
                <span class="search-ico">${icon('search')}</span>
                <label class="sr-only" for="dictInput">输入要查询的英文单词</label>
                <input id="dictInput" name="word" type="text" autocomplete="off" spellcheck="false" placeholder="输入英文单词 / 中文词语，如 ubiquitous、你好…" maxlength="80" />
                <select class="select dict-mode-quick" id="dictModeQuick" aria-label="本次查词词典模式">
                  <option value="bilingual" ${getSettings().dictionaryMode === 'english' ? '' : 'selected'}>英汉</option>
                  <option value="english" ${getSettings().dictionaryMode === 'english' ? 'selected' : ''}>英英</option>
                </select>
                <button class="btn btn-primary" type="submit">查词</button>
                <button class="btn btn-ghost btn-sm" type="button" id="dictReset">${icon('rotate')}重置</button>
              </form>
              <div class="search-hints" id="searchHints">
                <span>试试：</span>
                ${SUGGESTIONS.slice(0, 4).map((word) => `<button type="button" class="chip-btn" data-suggest="${word}">${word}</button>`).join('')}
                ${
                  recent.length
                    ? `<span style="margin-left:4px">最近：</span>${recent
                        .slice(0, 3)
                        .map((word) => `<button type="button" class="chip-btn" data-suggest="${escapeHtml(word)}">${escapeHtml(word)}</button>`)
                        .join('')}`
                    : ''
                }
              </div>
              <div id="dictResult" data-hover-lookup aria-live="polite">
                <div class="empty-state dict-initial-empty" style="padding:34px 16px;margin-top:18px">
                  <div class="empty-ico">${icon('search')}</div>
                  <h3>在站内直接看释义和例句</h3>
                  <p>输入一个英文单词或短语，释义、音标、短语搭配与双语例句会显示在这里。</p>
                </div>
              </div>`
              : `<div class="empty-state dict-off-empty" style="padding:34px 16px;margin-top:18px">
                  <div class="empty-ico">${icon('info')}</div>
                  <h3>有道词典插件已关闭</h3>
                  <p>在「设置 → 插件管理」中重新开启“有道词典查词”即可使用。</p>
                  <a class="btn btn-ghost btn-sm" href="#/settings">去设置</a>
                </div>`
          }
        </section>
        <div class="home-side">
          ${quickLinksHtml()}
          <section class="side-card quote-card" id="quoteCard" data-hover-lookup>
            ${quoteCardHtml(currentQuote)}
          </section>
        </div>
      </div>
    </div>
  `;

  hydrateIcons(root);

  /* ----------------------- 随机词卡 ----------------------- */
  const card = root.querySelector('#vocabCard');
  const quoteCard = root.querySelector('#quoteCard');

  const paintWord = (next) => {
    currentWord = next;
    card.innerHTML = wordCardHtml(next);
    hydrateIcons(card);
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
  };

  const refreshWord = async ({ force = false } = {}) => {
    try {
      const next = await randomVocabulary(currentWord.word, { force });
      paintWord(next);
    } catch {
      toast('换词失败，请稍后再试', 'error');
    }
  };

  const paintQuote = (quote) => {
    currentQuote = quote;
    if (quote?.en) sessionStorage.setItem('kaixuan.lastQuoteEn', quote.en);
    quoteCard.innerHTML = quoteCardHtml(quote);
    hydrateIcons(quoteCard);
    quoteCard.classList.remove('flash');
    void quoteCard.offsetWidth;
    quoteCard.classList.add('flash');
  };

  /* ----------------------- 联网扩充 ----------------------- */
  const updateQuotes = async (button) => {
    setBusy(button, true, '扩充语录中…');
    try {
      const result = await updateHomeContent('quotes', 10);
      quotes = await getQuotes({ force: true });
      paintQuote(result.items?.[0] || randomQuote(quotes, currentQuote?.en || ''));
      toast(`金句库已新增 ${result.added} 条，共 ${result.total} 条`, 'success', 4200);
    } catch (error) {
      toast(error.message || '金句更新失败', 'error', 5000);
    } finally {
      setBusy(button, false);
    }
  };

  root.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (button?.dataset.action === 'quote-next') {
      paintQuote(randomQuote(quotes, currentQuote?.en || ''));
      return;
    }
    if (button?.dataset.action === 'update-quotes') {
      updateQuotes(button);
      return;
    }
    if (event.target.closest('#refreshWord')) refreshWord();
    if (event.target.closest('#copyWord')) copyText(currentWord.word);
  });

  /* ----------------------- 有道词典 ----------------------- */
  if (!dictionaryOn) return;
  const form = root.querySelector('#dictForm');
  const input = root.querySelector('#dictInput');
  const result = root.querySelector('#dictResult');
  const modeSelect = root.querySelector('#dictModeQuick');
  const initialResultHtml = result.innerHTML;
  const defaultMode = getSettings().dictionaryMode === 'english' ? 'english' : 'bilingual';

  const search = async (word) => {
    const query = String(word || '').trim();
    if (!query) {
      toast('请先输入一个单词', 'warning');
      input?.focus();
      return;
    }
    if (input) input.value = query;
    result.innerHTML = dictionaryLoadingHtml(query);
    try {
      const data = await lookupWord(query, {
        mode: modeSelect?.value === 'english' ? 'english' : 'bilingual',
      });
      result.innerHTML = dictionaryHtml(data, { showExamples: examplesOn });
      bindDictionaryAudio(result);
      hydrateIcons(result);
      addRecentSearch(data.word || query);
    } catch (error) {
      result.innerHTML = dictionaryErrorHtml(error.message, query);
      hydrateIcons(result);
    }
  };

  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    search(input?.value);
  });
  root.querySelectorAll('[data-suggest]').forEach((button2) => {
    button2.addEventListener('click', () => search(button2.dataset.suggest));
  });
  input?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      input.value = '';
      if (modeSelect) modeSelect.value = defaultMode;
      result.innerHTML = initialResultHtml;
      hydrateIcons(result);
    }
  });
  root.querySelector('#dictReset')?.addEventListener('click', () => {
    if (input) input.value = '';
    if (modeSelect) modeSelect.value = defaultMode;
    result.innerHTML = initialResultHtml;
    hydrateIcons(result);
    input?.focus();
    toast('已重置查词面板', 'info', 1600);
  });
}
