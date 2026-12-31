/**
 * 素材积累
 * ------------------------------------------------------------
 * 数据源：网站本地文件 data/materials.json（服务端读写），因此复制整个网站目录即可带走素材库。
 * 功能：查看 / 创建 / 修改 / 删除 / 收藏加分 / 自定义分组 / 批量转组 / 导出 JSON。
 * 默认排序：收藏分高者优先，其余按最近修改时间倒序。
 * 有道联动：编辑素材时可查询英文素材的推荐释义与例句，一键填入。
 */
import { lookupWord } from '../api.js';
import {
  loadMaterialLibrary,
  persistMaterialLibrary,
  makeMaterialId,
  getGroupName,
  sortMaterials,
  materialsInGroup,
  DEFAULT_GROUP_ID,
} from '../material-store.js';
import {
  escapeHtml,
  hydrateIcons,
  icon,
  openDialog,
  confirmDialog,
  toast,
  relativeTime,
} from '../utils.js';
import {
  ensureUserFavorites,
  getFavoriteMap,
  getFavoriteCount,
  addFavorite,
} from '../material-favorites.js';
import { exportMaterialsPdf } from '../material-export.js';

function cloneLibrary(library) {
  return typeof structuredClone === 'function'
    ? structuredClone(library)
    : JSON.parse(JSON.stringify(library));
}

function materialCardHtml(material, { batchMode, selected, library, pulse = false, expanded = false }) {
  const favScore = Number(material.userScore ?? material.score) || 0;
  return `
    <article class="material-card ${selected ? 'selected' : ''} ${material.isNew ? 'is-new' : ''} ${pulse ? 'fav-pulse' : ''} ${expanded ? 'expanded' : ''} ${batchMode ? 'batch-selectable' : ''}" data-material-id="${material.id}" ${material.example ? `aria-expanded="${expanded}"` : ''}>
      <div class="material-card-top">
        ${
          batchMode
            ? `<input type="checkbox" class="select-box" data-select-id="${material.id}" ${selected ? 'checked' : ''} aria-label="选择素材 ${escapeHtml(material.content)}" />`
            : ''
        }
        <h3 class="material-word">${escapeHtml(material.content)}${material.isNew ? '<span class="material-new-badge">新</span>' : ''}</h3>
        <button type="button" class="material-fav ${favScore > 0 ? 'has-score' : ''}" data-fav="${material.id}" title="每点击一次热度 +1">
          ${icon('heart')}<span>${favScore}</span>
        </button>
      </div>
      ${material.meaning ? `<p class="material-meaning">${escapeHtml(material.meaning)}</p>` : ''}
      ${material.note ? `<p class="material-note">备注：${escapeHtml(material.note)}</p>` : ''}
      <div class="material-foot">
        <span class="material-group-tag">${icon('folder')}${escapeHtml(getGroupName(library, material.groupId))} · ${relativeTime(material.updatedAt)}</span>
        ${material.example ? `<span class="material-expand-hint">${icon('chevronRight')}<span class="material-expand-text">${expanded ? '收起例句' : '展开例句'}</span></span>` : ''}
        <div class="material-actions">
          <button type="button" class="material-action" data-edit="${material.id}" aria-label="编辑素材" title="编辑">${icon('edit')}</button>
          <button type="button" class="material-action danger" data-delete="${material.id}" aria-label="删除素材" title="删除">${icon('trash')}</button>
        </div>
      </div>
    </article>
  `;
}

function materialExampleRowHtml(material, library) {
  return `
    <div class="material-example-row" data-example-row="${material.id}">
      <div class="material-example-card">
        <button type="button" class="icon-btn material-example-close" data-example-close="${material.id}" aria-label="收起例句">${icon('x')}</button>
        <div class="material-example-row-head">
          <span class="material-example-label">${icon('book')}例句</span>
          <strong>${escapeHtml(material.content)}</strong>
          <span class="material-group-tag">${escapeHtml(getGroupName(library, material.groupId))}</span>
        </div>
        <p class="material-example-row-en">${escapeHtml(material.example)}</p>
        ${material.exampleZh ? `<p class="material-example-row-zh">${escapeHtml(material.exampleZh)}</p>` : ''}
      </div>
    </div>`;
}

function materialFormHtml({ groups, material, defaultGroup }) {
  const groupOptions = groups
    .map(
      (group) =>
        `<option value="${group.id}" ${(material?.groupId || defaultGroup) === group.id ? 'selected' : ''}>${escapeHtml(group.name)}</option>`,
    )
    .join('');
  return `
    <form class="form-grid" id="materialForm">
      <div class="field">
        <label for="matContent">英文素材 <span class="field-hint">必填；支持单词、短语或整句</span></label>
        <input class="input" id="matContent" name="content" value="${escapeHtml(material?.content || '')}" placeholder="例如：of vital importance" maxlength="600" autocomplete="off" />
      </div>
      <div class="field">
        <label for="matMeaning">中文释义 <span class="field-hint">可点击有道推荐一键填入</span></label>
        <div class="key-row" style="margin-top:0">
          <input class="input" id="matMeaning" name="meaning" value="${escapeHtml(material?.meaning || '')}" placeholder="例如：至关重要的" maxlength="600" />
          <button type="button" class="btn btn-soft btn-sm" id="dictRecommend">${icon('book')}有道推荐</button>
        </div>
        <div class="dict-recommend" id="dictRecommendBox" hidden></div>
      </div>
      <div class="field">
        <label for="matExample">英文例句 <span class="field-hint">可选</span></label>
        <textarea class="textarea" id="matExample" name="example" style="min-height:88px" placeholder="写一个能体现用法的英文例句……" maxlength="1600">${escapeHtml(material?.example || '')}</textarea>
      </div>
      <div class="field">
        <label for="matExampleZh">例句翻译 <span class="field-hint">可选</span></label>
        <textarea class="textarea" id="matExampleZh" name="exampleZh" style="min-height:64px" placeholder="例句的中文翻译，方便快速理解……" maxlength="1600">${escapeHtml(material?.exampleZh || '')}</textarea>
      </div>
      <div class="field">
        <label for="matNote">备注 <span class="field-hint">可选</span></label>
        <textarea class="textarea" id="matNote" name="note" style="min-height:72px" placeholder="使用场景、易错点、替换对象……" maxlength="1600">${escapeHtml(material?.note || '')}</textarea>
      </div>
      <div class="field">
        <label for="matGroup">所属分组</label>
        <select class="select" id="matGroup" name="groupId">${groupOptions}</select>
      </div>
      ${material ? `<p class="tiny muted" style="margin:0">我的收藏热度：${getFavoriteCount(material.id)} · 最近修改：${relativeTime(material.updatedAt)}</p>` : ''}
    </form>
  `;
}

function bindDictionaryRecommendation(dialog, ctx) {
  const button = dialog.querySelector('#dictRecommend');
  const box = dialog.querySelector('#dictRecommendBox');
  const contentInput = dialog.querySelector('#matContent');
  const meaningInput = dialog.querySelector('#matMeaning');
  const exampleInput = dialog.querySelector('#matExample');
  const exampleZhInput = dialog.querySelector('#matExampleZh');
  if (!button || !box) return;

  button.addEventListener('click', async () => {
    if (!ctx.isPluginEnabled('dictionary')) {
      toast('有道词典插件已在设置中关闭', 'warning');
      return;
    }
    const raw = contentInput?.value.trim() || '';
    if (!raw) {
      toast('请先填写英文素材，再获取推荐释义', 'warning');
      contentInput?.focus();
      return;
    }
    button.disabled = true;
    const original = button.innerHTML;
    button.innerHTML = `<span class="spinner"></span><span>查询中</span>`;
    box.hidden = false;
    box.innerHTML = '<p class="tiny muted" style="margin:0">正在向有道词典查询…</p>';
    try {
      let data;
      let fallbackWord = '';
      try {
        data = await lookupWord(raw);
      } catch (firstError) {
        const firstWord = raw.match(/[A-Za-z][A-Za-z'-]+/)?.[0] || '';
        if (firstWord && firstWord.toLowerCase() !== raw.toLowerCase()) {
          data = await lookupWord(firstWord);
          fallbackWord = firstWord;
        } else {
          throw firstError;
        }
      }
      const definitions = data.definitions || [];
      const examples = (data.examples || []).slice(0, 3);
      if (!definitions.length && !examples.length) throw new Error('没有可推荐的释义');
      box.innerHTML = `
        <h4>${escapeHtml(data.word || raw)} ${fallbackWord ? `<span class="tiny muted">（按单词 ${escapeHtml(fallbackWord)} 查询）</span>` : ''}</h4>
        ${definitions
          .slice(0, 6)
          .map(
            (item, index) => `
            <div class="dict-rec-item">
              <span><strong>${escapeHtml(item.pos || '')}</strong> ${escapeHtml(item.meaning)}</span>
              <button type="button" class="dict-rec-fill" data-fill-meaning="${index}">填入释义</button>
            </div>`,
          )
          .join('')}
        ${examples
          .map(
            (item, index) => `
            <div class="dict-rec-item">
              <span class="tiny">${escapeHtml(item.en)}${item.zh ? `<br><span class="muted">${escapeHtml(item.zh)}</span>` : ''}</span>
              <button type="button" class="dict-rec-fill" data-fill-example="${index}">填入例句</button>
            </div>`,
          )
          .join('')}
        <p class="tiny muted" style="margin:8px 0 0">来源：${escapeHtml(data.source || '有道词典')}</p>
      `;
      box.querySelectorAll('[data-fill-meaning]').forEach((fillButton) => {
        fillButton.addEventListener('click', () => {
          const item = definitions[Number(fillButton.dataset.fillMeaning)];
          if (item && meaningInput) {
            meaningInput.value = `${item.pos ? `${item.pos} ` : ''}${item.meaning}`.trim();
            meaningInput.focus();
            toast('已填入推荐释义', 'success');
          }
        });
      });
      box.querySelectorAll('[data-fill-example]').forEach((fillButton) => {
        fillButton.addEventListener('click', () => {
          const item = examples[Number(fillButton.dataset.fillExample)];
          if (item && exampleInput) {
            exampleInput.value = item.en;
            if (item.zh && exampleZhInput) exampleZhInput.value = item.zh;
            exampleInput.focus();
            toast('已填入例句', 'success');
          }
        });
      });
    } catch (error) {
      box.innerHTML = `<p class="tiny" style="margin:0;color:var(--error)">${escapeHtml(error.message || '查询失败，请手动填写释义')}</p>`;
    } finally {
      button.disabled = false;
      button.innerHTML = original;
      hydrateIcons(button);
    }
  });
}

function openMaterialDialog({ material = null, groups, defaultGroup, ctx, onSubmit }) {
  const title = material ? '编辑素材' : '新建素材';
  const subtitle = material
    ? '修改后会写回 data/materials.json，并更新修改时间。'
    : '新素材会保存到网站本地文件 data/materials.json。';
  openDialog({
    title,
    subtitle,
    content: materialFormHtml({ groups, material, defaultGroup }),
    buttons: [
      { label: '取消', variant: 'btn-ghost' },
      {
        label: '保存素材',
        variant: 'btn-primary',
        icon: 'check',
        onClick: async (dialog) => {
          const form = dialog.querySelector('#materialForm');
          const data = {
            content: form.querySelector('[name="content"]').value,
            meaning: form.querySelector('[name="meaning"]').value,
            example: form.querySelector('[name="example"]').value,
            exampleZh: form.querySelector('[name="exampleZh"]').value,
            note: form.querySelector('[name="note"]').value,
            groupId: form.querySelector('[name="groupId"]').value,
          };
          if (!data.content.trim()) {
            toast('请填写英文素材内容', 'warning');
            form.querySelector('[name="content"]').focus();
            return false;
          }
          try {
            await onSubmit(data);
            return true;
          } catch (error) {
            toast(error.message || '保存失败', 'error');
            return false;
          }
        },
      },
    ],
    onOpen: (dialog) => {
      bindDictionaryRecommendation(dialog, ctx);
      const content = dialog.querySelector('#matContent');
      if (!material && content) content.focus();
    },
  });
}

function openGroupDialog({ group = null, onSubmit }) {
  const isEdit = Boolean(group);
  openDialog({
    title: isEdit ? '重命名分组' : '新建分组',
    subtitle: '分组与素材会一起保存在网站本地文件 data/materials.json。',
    content: `
      <div class="field">
        <label for="groupName">分组名称</label>
        <input class="input" id="groupName" maxlength="20" value="${escapeHtml(group?.name || '')}" placeholder="例如：环保话题 / 情绪描写" />
      </div>`,
    buttons: [
      { label: '取消', variant: 'btn-ghost' },
      {
        label: isEdit ? '保存名称' : '创建分组',
        variant: 'btn-primary',
        icon: 'check',
        onClick: async (dialog) => {
          const input = dialog.querySelector('#groupName');
          try {
            await onSubmit(input.value);
            return true;
          } catch (error) {
            toast(error.message || '操作失败', 'error');
            return false;
          }
        },
      },
    ],
    onOpen: (dialog) => {
      const input = dialog.querySelector('#groupName');
      input?.focus();
      input?.select();
    },
  });
}

/* ------------------------------- 视图 ------------------------------- */
export async function mount(root, ctx) {
  const state = {
    library: null,
    selectedGroup: 'all',
    sortMode: 'default',
    batchMode: false,
    selectedIds: new Set(),
    saving: false,
    searchQuery: '',
    favPulseId: '',
    expandedId: '',
  };

  root.innerHTML = `
    <div class="page material-page">
      <a class="back-link" href="#/practice">${icon('arrowLeft')}返回练习区</a>
      <div class="page-head">
        <div>
          <span class="eyebrow">MATERIAL LIBRARY</span>
          <h1>素材积累</h1>
        </div>
      </div>
          <div class="material-search-bar">
        <span class="material-search-ico">${icon('search')}</span>
        <input id="materialSearch" type="search" placeholder="搜索素材：英文表达、释义、例句或备注……" autocomplete="off" aria-label="搜索素材" />
        <button type="button" class="material-search-clear" data-action="clear-search" aria-label="清空搜索">${icon('x')}</button>
      </div>
      <div class="material-layout">
        <aside class="group-sidebar">
          <div class="group-sidebar-head">
            <h2>我的分组</h2>
            <button type="button" class="icon-btn" data-action="add-group" aria-label="新建分组" title="新建分组">${icon('plus')}</button>
          </div>
          <div class="group-list" id="groupList"></div>
        </aside>
        <div class="material-main" id="materialMain">
          <div class="page-loading"><span class="spinner"></span><p>正在读取本地素材库…</p></div>
        </div>
      </div>
      <div class="material-scroll-jump" id="materialScrollJump" aria-label="素材页快速滚动">
        <button type="button" class="material-scroll-btn" data-material-scroll="top" aria-label="回到顶部" title="回到顶部">${icon('chevronDown')}</button>
        <button type="button" class="material-scroll-btn" data-material-scroll="bottom" aria-label="去到底部" title="去到底部">${icon('chevronDown')}</button>
      </div>
    </div>
  `;
  hydrateIcons(root);

  const groupList = root.querySelector('#groupList');
  const main = root.querySelector('#materialMain');
  const searchInput = root.querySelector('#materialSearch');

  const showError = (error) => {
    groupList.innerHTML = '';
    main.innerHTML = `
      <div class="empty-state">
        <div class="empty-ico">${icon('alert')}</div>
        <h3>素材库读取失败</h3>
        <p>${escapeHtml(error.message || '请检查 data/materials.json 是否存在且为合法 JSON。')}</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="retry-load">${icon('refresh')}重新读取</button>
      </div>`;
    hydrateIcons(main);
  };

  const repaint = () => {
    if (!state.library) return;
    const library = state.library;
    const groups = library.groups;
    const allMaterials = library.materials;
    const counts = Object.fromEntries(groups.map((group) => [group.id, 0]));
    allMaterials.forEach((item) => {
      if (counts[item.groupId] == null) counts[item.groupId] = 0;
      counts[item.groupId] += 1;
    });
    const idsForGroup = (groupId) =>
      groupId === 'all'
        ? allMaterials.map((item) => item.id)
        : allMaterials.filter((item) => item.groupId === groupId).map((item) => item.id);
    const selectionForGroup = (groupId) => {
      const ids = idsForGroup(groupId);
      const selected = ids.filter((id) => state.selectedIds.has(id)).length;
      return { total: ids.length, selected, checked: ids.length > 0 && selected === ids.length };
    };

    groupList.innerHTML = [
      `<div class="group-row">
        ${state.batchMode ? `<input type="checkbox" class="group-check" data-group-select="all" aria-label="全选所有分组" ${selectionForGroup('all').checked ? 'checked' : ''} />` : ''}
        <button type="button" class="group-item ${state.selectedGroup === 'all' ? 'active' : ''}" data-group-id="all">
          <span class="group-name">${icon('layers')}<span>全部素材</span></span>
          <span class="group-count">${allMaterials.length}</span>
        </button>
      </div>`,
      ...groups.map(
        (group) => `
        <div class="group-row ${state.selectedGroup === group.id ? 'has-active' : ''}">
          ${state.batchMode ? `<input type="checkbox" class="group-check" data-group-select="${group.id}" aria-label="全选分组 ${escapeHtml(group.name)}" ${selectionForGroup(group.id).checked ? 'checked' : ''} />` : ''}
          <button type="button" class="group-item ${state.selectedGroup === group.id ? 'active' : ''}" data-group-id="${group.id}">
            <span class="group-name">${icon('folder')}<span>${escapeHtml(group.name)}</span></span>
            <span class="group-count">${counts[group.id] || 0}</span>
          </button>
          ${
            group.system
              ? ''
              : `<div class="group-tools">
                  <button type="button" class="group-tool" data-rename-group="${group.id}" aria-label="重命名分组" title="重命名">${icon('edit')}</button>
                  <button type="button" class="group-tool" data-delete-group="${group.id}" aria-label="删除分组" title="删除">${icon('trash')}</button>
                </div>`
          }
        </div>`,
      ),
    ].join('');
    if (state.batchMode) {
      groupList.querySelectorAll('[data-group-select]').forEach((input) => {
        const info = selectionForGroup(input.dataset.groupSelect);
        input.indeterminate = info.selected > 0 && !info.checked;
      });
    }

    const query = state.searchQuery.trim().toLowerCase();
    const rawPool = query
      ? library.materials.filter((material) =>
          [
            material.content,
            material.meaning,
            material.example,
            material.exampleZh,
            material.note,
            getGroupName(library, material.groupId),
          ]
            .join(' ')
            .toLowerCase()
            .includes(query),
        )
      : materialsInGroup(library, state.selectedGroup);
    const favoriteMap = getFavoriteMap();
    const pool = rawPool.map((material) => ({
      ...material,
      userScore: Number(favoriteMap[material.id]) || 0,
    }));
    const visible = sortMaterials(pool, state.sortMode);
    const groupName = query
      ? `搜索：${state.searchQuery.trim()}`
      : getGroupName(library, state.selectedGroup);
    const selectedCount = state.selectedIds.size;
    const batchBar = state.batchMode
      ? `
        <div class="batch-bar">
          <strong>已选 ${selectedCount} 项</strong>
          <button type="button" class="btn btn-ghost btn-sm" data-action="select-all">全选当前分组</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="select-all-groups">全选所有分组</button>
          <span class="spacer"></span>
          <select class="select" id="batchGroupSelect" aria-label="批量移动到分组">
            ${groups.map((group) => `<option value="${group.id}">${escapeHtml(group.name)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-soft btn-sm" data-action="batch-move" ${selectedCount ? '' : 'disabled'}>${icon('move')}移动分组</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="batch-pdf" ${selectedCount ? '' : 'disabled'}>${icon('download')}导出 PDF</button>
          <button type="button" class="btn btn-danger btn-sm" data-action="batch-delete" ${selectedCount ? '' : 'disabled'}>${icon('trash')}删除</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="batch-exit">${icon('x')}退出</button>
        </div>`
      : '';

    main.innerHTML = `
      <div class="material-toolbar">
        <div class="toolbar-title">
          <h2>${escapeHtml(groupName)}</h2>
          <span>${visible.length} 条${state.batchMode ? ' · 批量管理中' : ''}</span>
        </div>
        <div class="toolbar-sort">
          <div class="sort-pills" role="tablist" aria-label="素材排序">
            <button type="button" data-sort="default" class="${state.sortMode === 'default' ? 'active' : ''}" role="tab" aria-selected="${state.sortMode === 'default'}">收藏优先</button>
            <button type="button" data-sort="time" class="${state.sortMode === 'time' ? 'active' : ''}" role="tab" aria-selected="${state.sortMode === 'time'}">最近修改</button>
          </div>
        </div>
        <button type="button" class="btn btn-soft btn-sm" data-action="export-pdf" title="选择素材后导出 PDF">${icon('download')}导出 PDF</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="toggle-batch">${icon('list')}${state.batchMode ? '退出批量' : '批量管理'}</button>
        <button type="button" class="btn btn-primary btn-sm" data-action="add-material">${icon('plus')}新建素材</button>
      </div>
      ${
        visible.length
          ? `<div class="material-grid ${state.batchMode ? 'batch-mode' : ''}">${visible
              .map((material) => {
                const card = materialCardHtml(material, {
                  batchMode: state.batchMode,
                  selected: state.selectedIds.has(material.id),
                  library,
                  pulse: state.favPulseId === material.id,
                  expanded: state.expandedId === material.id,
                });
                return `${card}${state.expandedId === material.id ? materialExampleRowHtml(material, library) : ''}`;
              })
              .join('')}</div>`
          : `<div class="empty-state">
              <div class="empty-ico">${icon('book')}</div>
              <h3>${query ? '没有找到匹配的素材' : '这个分组还没有素材'}</h3>
              <p>${
                query
                  ? `没有素材匹配“${escapeHtml(state.searchQuery.trim())}”。试试英文单词、中文释义或例句中的关键词。`
                  : '把阅读中遇到的好表达存进来。素材会同步写入 data/materials.json，可随网站一起复制备份。'
              }</p>
              ${
                query
                  ? `<button type="button" class="btn btn-ghost btn-sm" data-action="clear-search">${icon('x')}清空搜索</button>`
                  : `<button type="button" class="btn btn-primary btn-sm" data-action="add-material">${icon('plus')}新建第一条素材</button>`
              }
            </div>`
      }
      ${batchBar}
    `;
    hydrateIcons(groupList);
    hydrateIcons(main);
  };

  /* 例句展开：只改动当前卡片与例句行，避免整页重绘造成的卡顿。 */
  const prefersReducedMotion = () =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const exampleCardFor = (id) =>
    [...main.querySelectorAll('.material-card')].find((card) => card.dataset.materialId === id) || null;

  const exampleRowFor = (id) =>
    [...main.querySelectorAll('[data-example-row]')].find(
      (row) => row.dataset.exampleRow === id && !row.classList.contains('is-closing'),
    ) || null;

  const syncExampleCard = (card, expanded) => {
    if (!card) return;
    card.classList.toggle('expanded', expanded);
    card.setAttribute('aria-expanded', String(expanded));
    const label = card.querySelector('.material-expand-text');
    if (label) label.textContent = expanded ? '收起例句' : '展开例句';
  };

  const openExampleRow = (material) => {
    const card = exampleCardFor(material.id);
    if (!card) return;
    // 快速连点时，先清掉同一条素材还没收完的旧行，保证页面中只出现一份例句。
    main.querySelectorAll('[data-example-row]').forEach((row) => {
      if (row.dataset.exampleRow === material.id) {
        (row.getAnimations?.({ subtree: true }) || []).forEach((item) => item.cancel());
        row.remove();
      }
    });
    const holder = document.createElement('div');
    holder.innerHTML = materialExampleRowHtml(material, state.library);
    const row = holder.firstElementChild;
    if (!row) return;
    card.insertAdjacentElement('afterend', row);
    syncExampleCard(card, true);
    if (prefersReducedMotion() || typeof row.animate !== 'function') return;
    const height = Math.max(0, row.getBoundingClientRect().height);
    row.style.overflow = 'hidden';
    const expansion = row.animate(
      [
        { height: '0px', opacity: 0 },
        { height: `${height}px`, opacity: 1 },
      ],
      { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
    expansion.onfinish = () => {
      row.style.overflow = '';
    };
    row.querySelector('.material-example-card')?.animate(
      [
        { transform: 'translateY(-6px)', opacity: 0 },
        { transform: 'translateY(0)', opacity: 1 },
      ],
      { duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  };

  const collapseExampleRow = (row, card) => {
    syncExampleCard(card, false);
    if (!row) return;
    const height = row.getBoundingClientRect().height;
    (row.getAnimations?.({ subtree: true }) || []).forEach((item) => item.cancel());
    if (prefersReducedMotion() || typeof row.animate !== 'function') {
      row.remove();
      return;
    }
    row.classList.add('is-closing');
    row.style.overflow = 'hidden';
    const collapse = row.animate(
      [
        { height: `${height}px`, opacity: 1 },
        { height: '0px', opacity: 0 },
      ],
      { duration: 240, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    );
    collapse.onfinish = () => row.remove();
  };

  const toggleExample = (material) => {
    if (!material?.example) return;
    const currentId = state.expandedId;
    if (currentId === material.id) {
      state.expandedId = '';
      collapseExampleRow(exampleRowFor(currentId), exampleCardFor(currentId));
      return;
    }
    if (currentId) {
      collapseExampleRow(exampleRowFor(currentId), exampleCardFor(currentId));
    }
    state.expandedId = material.id;
    openExampleRow(material);
  };

  /**
   * 修改素材库并写回服务端文件。
   * 失败时回滚内存数据并抛出错误，由调用方显示 toast。
   */
  const commit = async (mutator) => {
    if (!state.library) throw new Error('素材库尚未加载');
    if (state.saving) throw new Error('正在保存，请稍候再试');
    const before = cloneLibrary(state.library);
    const next = cloneLibrary(state.library);
    state.saving = true;
    try {
      mutator(next);
      state.library = await persistMaterialLibrary(next);
      const validIds = new Set(state.library.materials.map((item) => item.id));
      [...state.selectedIds].forEach((id) => {
        if (!validIds.has(id)) state.selectedIds.delete(id);
      });
      if (state.selectedGroup !== 'all' && !state.library.groups.some((group) => group.id === state.selectedGroup)) {
        state.selectedGroup = 'all';
      }
      repaint();
    } catch (error) {
      state.library = before;
      repaint();
      throw error;
    } finally {
      state.saving = false;
    }
  };

  const enterGroup = (groupId) => {
    state.selectedGroup = groupId;
    state.selectedIds.clear();
    repaint();
  };

  const load = async () => {
    try {
      state.library = await loadMaterialLibrary({ force: true });
      ensureUserFavorites(state.library.materials);
      repaint();
    } catch (error) {
      showError(error);
    }
  };

  root.addEventListener('click', async (event) => {
    const exampleClose = event.target.closest('[data-example-close]');
    if (exampleClose) {
      const id = exampleClose.dataset.exampleClose;
      if (state.expandedId === id) state.expandedId = '';
      collapseExampleRow(exampleClose.closest('[data-example-row]'), exampleCardFor(id));
      return;
    }
    const card = event.target.closest('.material-card');
    if (card && !event.target.closest('button, a, input, select, textarea')) {
      const id = card.dataset.materialId;
      if (!id) return;
      if (state.batchMode) {
        if (state.selectedIds.has(id)) state.selectedIds.delete(id);
        else state.selectedIds.add(id);
        repaint();
      } else {
        const material = state.library?.materials.find((item) => item.id === id);
        if (!material?.example) return;
        toggleExample(material);
      }
      return;
    }
    const target = event.target.closest(
      '[data-action], [data-group-id], [data-fav], [data-edit], [data-delete], [data-rename-group], [data-delete-group]',
    );
    if (!target) return;

    if (target.dataset.groupId) {
      enterGroup(target.dataset.groupId);
      return;
    }
    if (target.dataset.renameGroup) {
      if (!state.library) return;
      const group = state.library.groups.find((item) => item.id === target.dataset.renameGroup);
      if (group) {
        openGroupDialog({
          group,
          onSubmit: async (name) => {
            await commit((library) => {
              const clean = String(name || '').trim();
              if (!clean) throw new Error('分组名称不能为空');
              if (clean.length > 20) throw new Error('分组名称最多 20 个字');
              if (library.groups.some((item) => item.id !== group.id && item.name === clean)) {
                throw new Error('这个分组名称已经存在');
              }
              const found = library.groups.find((item) => item.id === group.id);
              if (found) found.name = clean;
            });
            toast('分组已重命名', 'success');
          },
        });
      }
      return;
    }
    if (target.dataset.deleteGroup) {
      if (!state.library) return;
      const group = state.library.groups.find((item) => item.id === target.dataset.deleteGroup);
      if (!group) return;
      const ok = await confirmDialog({
        title: '删除分组',
        message: `确定删除分组「${group.name}」吗？组内素材会移动到“未分组”，不会被删除。`,
        confirmText: '删除分组',
        danger: true,
      });
      if (!ok) return;
      try {
        await commit((library) => {
          const found = library.groups.find((item) => item.id === group.id);
          if (!found) throw new Error('分组不存在');
          if (found.system) throw new Error('系统分组不能删除');
          library.groups = library.groups.filter((item) => item.id !== group.id);
          library.materials.forEach((material) => {
            if (material.groupId === group.id) {
              material.groupId = DEFAULT_GROUP_ID;
              material.updatedAt = Date.now();
            }
          });
        });
        toast('分组已删除，素材已移动到未分组', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      return;
    }
    if (target.dataset.fav) {
      const id = target.dataset.fav;
      const count = addFavorite(id);
      state.favPulseId = id;
      repaint();
      setTimeout(() => {
        if (state.favPulseId === id) state.favPulseId = '';
      }, 650);
      toast(`我的收藏 +1，现在是 ${count}`, 'success', 1800);
      return;
    }
    if (target.dataset.edit) {
      if (!state.library) return;
      const material = state.library.materials.find((item) => item.id === target.dataset.edit);
      if (material) {
        openMaterialDialog({
          material,
          groups: state.library.groups,
          defaultGroup: material.groupId,
          ctx,
          onSubmit: async (data) => {
            await commit((library) => {
              const found = library.materials.find((item) => item.id === material.id);
              if (!found) throw new Error('素材不存在');
              found.content = String(data.content).trim();
              found.meaning = String(data.meaning).trim();
              found.example = String(data.example).trim();
              found.exampleZh = String(data.exampleZh).trim();
              found.note = String(data.note).trim();
              found.groupId = data.groupId || found.groupId;
              found.updatedAt = Date.now();
            });
            toast('素材已更新', 'success');
          },
        });
      }
      return;
    }
    if (target.dataset.delete) {
      if (!state.library) return;
      const material = state.library.materials.find((item) => item.id === target.dataset.delete);
      if (!material) return;
      const ok = await confirmDialog({
        title: '删除素材',
        message: `确定删除「${material.content}」吗？此操作会同时更新 data/materials.json，不可撤销。`,
        confirmText: '删除',
        danger: true,
      });
      if (!ok) return;
      try {
        await commit((library) => {
          library.materials = library.materials.filter((item) => item.id !== material.id);
        });
        toast('素材已删除', 'success');
      } catch (error) {
        toast(error.message, 'error');
      }
      return;
    }

    switch (target.dataset.action) {
      case 'retry-load':
        await load();
        break;
      case 'clear-search':
        state.searchQuery = '';
        if (searchInput) searchInput.value = '';
        repaint();
        searchInput?.focus();
        break;
      case 'add-group':
        if (!state.library) return;
        openGroupDialog({
          onSubmit: async (name) => {
            await commit((library) => {
              const clean = String(name || '').trim();
              if (!clean) throw new Error('分组名称不能为空');
              if (clean.length > 20) throw new Error('分组名称最多 20 个字');
              if (library.groups.some((group) => group.name === clean)) throw new Error('这个分组名称已经存在');
              library.groups.push({
                id: makeMaterialId('group'),
                name: clean,
                system: false,
                createdAt: Date.now(),
              });
            });
            toast('分组已创建', 'success');
          },
        });
        break;
      case 'add-material':
        if (!state.library) return;
        openMaterialDialog({
          groups: state.library.groups,
          defaultGroup: state.selectedGroup === 'all' ? DEFAULT_GROUP_ID : state.selectedGroup,
          ctx,
          onSubmit: async (data) => {
            await commit((library) => {
              const timestamp = Date.now();
              library.materials.unshift({
                id: makeMaterialId('mat'),
                groupId: data.groupId || DEFAULT_GROUP_ID,
                content: String(data.content).trim(),
                meaning: String(data.meaning).trim(),
                example: String(data.example).trim(),
                exampleZh: String(data.exampleZh).trim(),
                note: String(data.note).trim(),
                score: 0,
                createdAt: timestamp,
                updatedAt: timestamp,
              });
            });
            toast('素材已加入素材库', 'success');
          },
        });
        break;
      case 'toggle-batch':
        state.batchMode = !state.batchMode;
        state.selectedIds.clear();
        repaint();
        break;
      case 'batch-exit':
        state.batchMode = false;
        state.selectedIds.clear();
        repaint();
        break;
      case 'select-all': {
        if (!state.library) return;
        const list = materialsInGroup(state.library, state.selectedGroup);
        const allSelected = list.length > 0 && list.every((item) => state.selectedIds.has(item.id));
        if (allSelected) list.forEach((item) => state.selectedIds.delete(item.id));
        else list.forEach((item) => state.selectedIds.add(item.id));
        repaint();
        break;
      }
      case 'select-all-groups': {
        if (!state.library) return;
        const allIds = state.library.materials.map((item) => item.id);
        if (allIds.length && allIds.every((id) => state.selectedIds.has(id))) state.selectedIds.clear();
        else allIds.forEach((id) => state.selectedIds.add(id));
        repaint();
        break;
      }
      case 'batch-pdf': {
        if (!state.library || !state.selectedIds.size) return;
        const selected = state.library.materials.filter((material) => state.selectedIds.has(material.id));
        try {
          exportMaterialsPdf(selected, state.library.groups, { title: '我的英语素材精选' });
          toast('已打开打印窗口，选择“另存为 PDF”即可保存', 'success', 4200);
        } catch (error) {
          toast(error.message || 'PDF 导出失败', 'error');
        }
        break;
      }
      case 'export-pdf': {
        if (!state.batchMode) {
          state.batchMode = true;
          state.selectedIds.clear();
          repaint();
          toast('已进入批量管理：勾选素材后，再点「导出 PDF」', 'info', 4200);
          break;
        }
        if (!state.library || !state.selectedIds.size) {
          toast('请先勾选要导出的素材', 'warning');
          break;
        }
        const selected = state.library.materials.filter((material) => state.selectedIds.has(material.id));
        try {
          exportMaterialsPdf(selected, state.library.groups, { title: '我的英语素材精选' });
          toast('已打开打印窗口，选择“另存为 PDF”即可保存', 'success', 4200);
        } catch (error) {
          toast(error.message || 'PDF 导出失败', 'error');
        }
        break;
      }
      case 'batch-move': {
        if (!state.selectedIds.size || !state.library) return;
        const select = main.querySelector('#batchGroupSelect');
        const targetGroup = select?.value;
        if (!targetGroup) return;
        try {
          const count = state.selectedIds.size;
          await commit((library) => {
            const ids = new Set(state.selectedIds);
            library.materials.forEach((material) => {
              if (ids.has(material.id)) {
                material.groupId = targetGroup;
                material.updatedAt = Date.now();
              }
            });
          });
          state.selectedIds.clear();
          repaint();
          toast(`已移动 ${count} 条素材到「${getGroupName(state.library, targetGroup)}」`, 'success');
        } catch (error) {
          toast(error.message, 'error');
        }
        break;
      }
      case 'batch-delete': {
        if (!state.selectedIds.size || !state.library) return;
        const count = state.selectedIds.size;
        const ok = await confirmDialog({
          title: '批量删除素材',
          message: `确定删除选中的 ${count} 条素材吗？此操作会同时更新 data/materials.json，不可撤销。`,
          confirmText: '全部删除',
          danger: true,
        });
        if (!ok) return;
        try {
          await commit((library) => {
            const ids = new Set(state.selectedIds);
            library.materials = library.materials.filter((item) => !ids.has(item.id));
          });
          state.selectedIds.clear();
          toast('选中的素材已删除', 'success');
        } catch (error) {
          toast(error.message, 'error');
        }
        break;
      }
      default:
        break;
    }
  });

  root.addEventListener('change', (event) => {
    const groupCheck = event.target.closest('[data-group-select]');
    if (groupCheck) {
      if (!state.library) return;
      const groupId = groupCheck.dataset.groupSelect;
      const ids =
        groupId === 'all'
          ? state.library.materials.map((material) => material.id)
          : materialsInGroup(state.library, groupId).map((material) => material.id);
      if (groupCheck.checked) ids.forEach((id) => state.selectedIds.add(id));
      else ids.forEach((id) => state.selectedIds.delete(id));
      repaint();
      return;
    }
    const checkbox = event.target.closest('[data-select-id]');
    if (checkbox) {
      if (checkbox.checked) state.selectedIds.add(checkbox.dataset.selectId);
      else state.selectedIds.delete(checkbox.dataset.selectId);
      repaint();
    }
  });

  root.addEventListener('click', (event) => {
    const sortButton = event.target.closest('[data-sort]');
    if (!sortButton || !state.library) return;
    const mode = ['default', 'time', 'score'].includes(sortButton.dataset.sort)
      ? sortButton.dataset.sort
      : 'default';
    state.sortMode = mode;
    repaint();
  });

  searchInput?.addEventListener('input', () => {
    state.searchQuery = searchInput.value;
    repaint();
  });

  const clearNewFlags = async () => {
    if (!state.library || !state.library.materials.some((material) => material.isNew)) return;
    const next = cloneLibrary(state.library);
    next.materials.forEach((material) => {
      material.isNew = false;
    });
    try {
      state.library = await persistMaterialLibrary(next);
    } catch (error) {
      console.warn('[素材库] 标记新素材已读失败：', error);
    }
  };

  const scrollJump = root.querySelector('#materialScrollJump');
  const updateScrollButtons = () => {
    if (!scrollJump) return;
    const y = window.scrollY || 0;
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    scrollJump.classList.toggle('show-top', y > 260);
    scrollJump.classList.toggle('show-bottom', y < max - 120);
    scrollJump.classList.toggle('at-bottom', y >= max - 120);
  };
  scrollJump?.addEventListener('click', (event) => {
    const direction = event.target.closest('[data-material-scroll]')?.dataset.materialScroll;
    if (!direction) return;
    window.scrollTo({
      top: direction === 'top' ? 0 : document.documentElement.scrollHeight,
      behavior: 'smooth',
    });
  });
  window.addEventListener('scroll', updateScrollButtons, { passive: true });
  window.addEventListener('resize', updateScrollButtons);
  const scrollJumpPoll = setInterval(updateScrollButtons, 350);
  ctx.signal?.addEventListener(
    'abort',
    () => {
      window.removeEventListener('scroll', updateScrollButtons);
      window.removeEventListener('resize', updateScrollButtons);
      clearInterval(scrollJumpPoll);
    },
    { once: true },
  );
  requestAnimationFrame(updateScrollButtons);

  await load();
  requestAnimationFrame(updateScrollButtons);
  setTimeout(clearNewFlags, 7000);
}
