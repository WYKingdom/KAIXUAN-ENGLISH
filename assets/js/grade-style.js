/**
 * 批改得分的档次显示。
 *
 * 1. tier（默认）：第X档，不显示图片；
 * 2. rank：王者荣耀段位名称 + 贴图，默认设置仍为第X档。
 *
 * 段位名称仅借用游戏里的等级名称作为学习反馈，等级映射以最终分数为准：
 *   第1档 荣耀王者（满分） / 第2档 最强王者 / 第3档 至尊星耀 / 第4档 永恒钻石
 *   第5档 尊贵铂金 / 第6档 荣耀黄金 / 第7档 秩序白银 / 第8档 倔强青铜
 */

export const GRADE_STYLE_TIER = 'tier';
export const GRADE_STYLE_RANK = 'rank';

export const GRADE_STYLES = [
  {
    id: GRADE_STYLE_TIER,
    name: '第X档',
    description: '默认 · 简洁文字，不显示贴图',
  },
  {
    id: GRADE_STYLE_RANK,
    name: '王者段位',
    description: '段位名称 + 段位贴图 · 荣耀王者到倔强青铜',
  },
];

/**
 * 从高到低排列。score 已到下一档门槛时进入下一档。
 * 应用文（满分 15）与读后续写（满分 25）分别使用符合官方五档的边界。
 */
export const GRADE_TIERS = [
  {
    tier: 1,
    name: '荣耀王者',
    asset: '01-glory-king.png',
    min: { 15: 15, 25: 25 },
  },
  {
    tier: 2,
    name: '最强王者',
    asset: '02-strongest-king.png',
    min: { 15: 14, 25: 23 },
  },
  {
    tier: 3,
    name: '至尊星耀',
    asset: '03-supreme-star.png',
    min: { 15: 13, 25: 21 },
  },
  {
    tier: 4,
    name: '永恒钻石',
    asset: '04-eternal-diamond.png',
    min: { 15: 12, 25: 19 },
  },
  {
    tier: 5,
    name: '尊贵铂金',
    asset: '05-noble-platinum.png',
    min: { 15: 10, 25: 16 },
  },
  {
    tier: 6,
    name: '荣耀黄金',
    asset: '06-glorious-gold.png',
    min: { 15: 7, 25: 11 },
  },
  {
    tier: 7,
    name: '秩序白银',
    asset: '07-order-silver.png',
    min: { 15: 4, 25: 6 },
  },
  {
    tier: 8,
    name: '倔强青铜',
    asset: '08-stubborn-bronze.png',
    min: { 15: 0, 25: 0 },
  },
];

export function normalizeGradeStyle(value) {
  return value === GRADE_STYLE_RANK ? GRADE_STYLE_RANK : GRADE_STYLE_TIER;
}

export function resolveGradeTier(score, scoreMax) {
  const value = Number(score);
  const max = Number(scoreMax);
  if (!Number.isFinite(value)) return null;
  const scale = max >= 20 ? 25 : 15;
  const normalized = Math.max(0, Math.min(max > 0 ? max : scale, value));
  return (
    GRADE_TIERS.find((item) => normalized >= item.min[scale]) ||
    GRADE_TIERS[GRADE_TIERS.length - 1]
  );
}

/** 根据当前选择生成得分左侧的档次徽标。默认样式不包含 img。 */
export function gradeBadgeHtml(score, scoreMax, style = GRADE_STYLE_TIER, { compact = false } = {}) {
  const tier = resolveGradeTier(score, scoreMax);
  if (!tier) return '';
  const activeStyle = normalizeGradeStyle(style);
  const tierText = `第${tier.tier}档`;
  if (activeStyle === GRADE_STYLE_RANK) {
    return `
      <span class="grade-badge grade-badge-rank grade-tier-${tier.tier}${compact ? ' is-compact' : ''}" title="${tierText} · ${tier.name}" aria-label="${tierText}，${tier.name}">
        <img class="grade-badge-emblem" src="./assets/ranks/${tier.asset}" alt="" width="36" height="48" loading="lazy" draggable="false" />
        <span class="grade-badge-name">${tier.name}</span>
      </span>`;
  }
  return `<span class="grade-badge grade-badge-tier grade-tier-${tier.tier}${compact ? ' is-compact' : ''}" title="${tierText}" aria-label="${tierText}">${tierText}</span>`;
}

export function gradeTierName(score, scoreMax, style = GRADE_STYLE_TIER) {
  const tier = resolveGradeTier(score, scoreMax);
  if (!tier) return '';
  return normalizeGradeStyle(style) === GRADE_STYLE_RANK ? tier.name : `第${tier.tier}档`;
}

/**
 * 兼容旧历史记录：旧版批改评语里可能写着“档位：第五档（普通尖子）→ 13 分”。
 * 展示时去掉旧档位名称，统一改用当前设置的档次标签（记录本身不改写）。
 */
export function formatGradeWording(text, score, scoreMax, style = GRADE_STYLE_TIER) {
  const raw = String(text || '');
  if (!raw) return '';
  const label = gradeTierName(score, scoreMax, style);
  if (!label) return raw;
  let result = raw
    // 整个“档位：旧档位 → X 分。”的引导语删掉，避免同时出现两套编号。
    .replace(
      /档位\s*[：:]\s*(?:第[一二三四五]档(?:（[^）]*）)?|(?:顶级惊艳|普通尖子|普通高手))(?:\s*(?:→|->|—|-)\s*[\d.]+\s*分?)?[。；;，,\s]*/g,
      '',
    )
    .replace(/第[一二三四五]档\s*（(?:顶级惊艳|普通尖子|普通高手)）/g, label)
    .replace(/(?:顶级惊艳|普通尖子|普通高手)/g, label)
    .replace(/第[一二三四五]档/g, label);
  // 替换后偶尔会出现“最强王者（最强王者）”，去重成一次。
  result = result.replace(
    /(荣耀王者|最强王者|至尊星耀|永恒钻石|尊贵铂金|荣耀黄金|秩序白银|倔强青铜|第\d+档)\s*[（(]\1[）)]/g,
    '$1',
  );
  return result.trim();
}
