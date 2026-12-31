import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import {
  GRADE_TIERS,
  formatGradeWording,
  gradeBadgeHtml,
  resolveGradeTier,
} from '../assets/js/grade-style.js';

test('应用文与读后续写的 8 档边界正确', () => {
  const cases = [
    [15, 15, 1, '荣耀王者'],
    [14.5, 15, 2, '最强王者'],
    [14, 15, 2, '最强王者'],
    [13.5, 15, 3, '至尊星耀'],
    [12, 15, 4, '永恒钻石'],
    [11.5, 15, 5, '尊贵铂金'],
    [10, 15, 5, '尊贵铂金'],
    [9.5, 15, 6, '荣耀黄金'],
    [7, 15, 6, '荣耀黄金'],
    [6.5, 15, 7, '秩序白银'],
    [4, 15, 7, '秩序白银'],
    [3.5, 15, 8, '倔强青铜'],
    [25, 25, 1, '荣耀王者'],
    [24.5, 25, 2, '最强王者'],
    [23, 25, 2, '最强王者'],
    [22.5, 25, 3, '至尊星耀'],
    [19, 25, 4, '永恒钻石'],
    [18.5, 25, 5, '尊贵铂金'],
    [16, 25, 5, '尊贵铂金'],
    [15.5, 25, 6, '荣耀黄金'],
    [11, 25, 6, '荣耀黄金'],
    [10.5, 25, 7, '秩序白银'],
    [6, 25, 7, '秩序白银'],
    [5.5, 25, 8, '倔强青铜'],
  ];
  for (const [score, max, tier, name] of cases) {
    const item = resolveGradeTier(score, max);
    assert.equal(item.tier, tier, `${score}/${max}`);
    assert.equal(item.name, name, `${score}/${max}`);
  }
  assert.equal(GRADE_TIERS.length, 8);
  for (const tier of GRADE_TIERS) {
    assert.equal(
      existsSync(new URL(`../assets/ranks/${tier.asset}`, import.meta.url)),
      true,
      `缺少段位贴图 ${tier.asset}`,
    );
  }
});

test('默认第X档不输出图片，王者段位才输出贴图和段位名', () => {
  const tierHtml = gradeBadgeHtml(14, 15, 'tier');
  const rankHtml = gradeBadgeHtml(14, 15, 'rank');
  assert.match(tierHtml, /第2档/);
  assert.doesNotMatch(tierHtml, /<img/);
  assert.match(rankHtml, /最强王者/);
  assert.match(rankHtml, /<img[^>]+02-strongest-king\.png/);
  assert.match(gradeBadgeHtml(15, 15, 'rank'), /荣耀王者/);
  assert.equal(gradeBadgeHtml(14, 15, 'invalid-style'), tierHtml);
});

test('旧历史评语在展示时替换为当前层次措辞，不改写存储', () => {
  const legacy = '档位：第五档（普通尖子）→ 13 分。内容要点完整。';
  assert.equal(formatGradeWording(legacy, 13, 15, 'tier'), '内容要点完整。');
  assert.equal(formatGradeWording(legacy, 13, 15, 'rank'), '内容要点完整。');
  assert.equal(formatGradeWording('仍属第五档（普通尖子）', 13, 15, 'tier'), '仍属第3档');
  assert.equal(formatGradeWording('仍属第五档（普通尖子）', 13, 15, 'rank'), '仍属至尊星耀');
});
