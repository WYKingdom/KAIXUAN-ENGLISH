'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  alignIssuesToSource,
  analyzeRevision,
  buildPreviousContext,
  countDistinctErrorSpans,
  countNewErrorSpans,
  reconcileWithPreviousIssues,
  resolveInternalConflicts,
} = require('../lib/grading-stability');

test('alignIssuesToSource 丢弃原文找不到的标注并还原原文引用', () => {
  const paragraphs = ['I very like it. I can swim.'];
  const issues = alignIssuesToSource(
    [
      { text: 'Very like', type: 'error', paragraph: 1, note: 'a' },
      { text: 'not in source', type: 'error', paragraph: 1, note: 'b' },
    ],
    paragraphs,
    'application',
  );
  assert.equal(issues.length, 1);
  assert.equal(issues[0].text, 'very like');
});

test('同一处重复/重叠的 error 只按一处硬伤计数', () => {
  const paragraphs = ['I very like it.'];
  const issues = [
    { text: 'very like', type: 'error', paragraph: 1 },
    { text: 'VERY LIKE', type: 'error', paragraph: 1 },
    { text: 'very', type: 'error', paragraph: 1 },
  ];
  assert.equal(countDistinctErrorSpans(issues, paragraphs, 'application'), 1);
});

test('同一片段兼有亮点与语法错误时保留 error 供硬伤计数，不被 good 掩盖', () => {
  const paragraphs = ['It refreshes our mind.'];
  const issues = resolveInternalConflicts(
    [
      { text: 'refreshes our mind', type: 'good', paragraph: 1, note: '好' },
      { text: 'refreshes our mind', type: 'error', paragraph: 1, note: '错' },
    ],
    paragraphs,
    'application',
  );
  assert.deepEqual(issues.map((item) => item.type).sort(), ['error', 'good']);
  assert.equal(countDistinctErrorSpans(issues, paragraphs, 'application'), 1);
});

test('按上轮 suggestion 修改后，换理由再批评同一区域会被过滤', () => {
  const previousParagraphs = ['I very like it.'];
  const paragraphs = ['I really like it.'];
  const previousIssues = [
    { text: 'very like', type: 'error', paragraph: 1, suggestion: 'really like', note: '搭配错误' },
  ];
  const revision = analyzeRevision({ previousParagraphs, currentParagraphs: paragraphs, previousIssues });
  assert.equal(revision.targeted, true);
  assert.equal(revision.resolved[0].suggestionUsed, true);
  const result = reconcileWithPreviousIssues({
    issues: [{ text: 'I really like it', type: 'nonstandard', paragraph: 1, note: '换理由', suggestion: 'I like it' }],
    paragraphs,
    previousIssues,
    previousParagraphs,
    revision,
  });
  assert.equal(result.some((item) => item.type !== 'good'), false);
  assert.match(buildPreviousContext({ previousScore: 11, previousScoreMax: 15, revision }), /视为已按建议修正/);
});

test('定向修订中新写出文本里的确凿错误仍可保留，旧文本不被突然加罪', () => {
  const previousParagraphs = ['I very like apples.'];
  const paragraphs = ['I really like apple.'];
  const previousIssues = [
    { text: 'very like', type: 'error', paragraph: 1, suggestion: 'really like', note: '搭配' },
  ];
  const revision = analyzeRevision({ previousParagraphs, currentParagraphs: paragraphs, previousIssues });
  const result = reconcileWithPreviousIssues({
    issues: [
      { text: 'apple', type: 'error', paragraph: 1, note: '新写出的单数错误' },
      { text: 'I', type: 'nonstandard', paragraph: 1, note: '旧文本中的无依据挑错' },
    ],
    paragraphs,
    previousIssues,
    previousParagraphs,
    revision,
  });
  assert.equal(result.some((item) => item.text === 'apple' && item.type === 'error'), true);
  assert.equal(result.some((item) => item.text === 'I'), false);
  assert.equal(countNewErrorSpans(result, previousParagraphs, paragraphs), 1);
});

test('上轮已经指出的问题若原样还在，保持原分类而不是改判成好句', () => {
  const paragraphs = ['I very like it.'];
  const previousParagraphs = ['I very like it.'];
  const previousIssues = [
    { text: 'very like', type: 'error', paragraph: 1, suggestion: 'really like', note: '搭配错误' },
  ];
  const revision = analyzeRevision({ previousParagraphs, currentParagraphs: paragraphs, previousIssues });
  const result = reconcileWithPreviousIssues({
    issues: [{ text: 'very like', type: 'good', paragraph: 1, note: '这次改成好句' }],
    paragraphs,
    previousIssues,
    previousParagraphs,
    revision,
  });
  assert.equal(result.some((item) => item.text.toLowerCase() === 'very like' && item.type === 'error'), true);
  assert.equal(result.some((item) => item.type === 'good'), false);
});

test('大改文本不误判为定向修订', () => {
  const previousParagraphs = ['I very like it.'];
  const paragraphs = ['A completely different essay about a school library and its volunteers.'];
  const revision = analyzeRevision({
    previousParagraphs,
    currentParagraphs: paragraphs,
    previousIssues: [{ text: 'very like', type: 'error', paragraph: 1 }],
  });
  assert.equal(revision.targeted, false);
});
