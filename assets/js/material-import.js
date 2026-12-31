/**
 * 素材库导入：
 * - JSON：支持网站“导出 JSON”生成的结构，或素材数组；
 * - Excel：支持网站导出的 .xls（HTML 表格）以及 CSV；
 * - 旧版二进制 .xlsx 不支持直接解析，可先另存为 CSV / 网站 .xls。
 */

const HEADER_MAP = {
  分组: 'groupName',
  内容: 'content',
  释义: 'meaning',
  英文例句: 'example',
  例句翻译: 'exampleZh',
  使用注释: 'note',
};

function clean(value, max = 5000) {
  return String(value ?? '').trim().slice(0, max);
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (char !== '\r') {
      cell += char;
    }
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function rowsToItems(rows) {
  if (!rows.length) return [];
  const header = rows[0].map((cell) => clean(cell, 40));
  const keys = header.map((cell) => HEADER_MAP[cell] || '');
  if (!keys.includes('content')) {
    throw new Error('表格缺少“内容”列，无法导入');
  }
  return rows
    .slice(1)
    .map((row) => {
      const item = {};
      keys.forEach((key, index) => {
        if (key) item[key] = clean(row[index], key === 'content' ? 5000 : 3000);
      });
      return item;
    })
    .filter((item) => item.content);
}

function parseHtmlTable(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const table = doc.querySelector('table');
  if (!table) throw new Error('没有找到 Excel 表格内容');
  const rows = [...table.querySelectorAll('tr')].map((tr) =>
    [...tr.querySelectorAll('th,td')].map((cell) => cell.textContent || ''),
  );
  return rowsToItems(rows);
}

function normalizeItems(items, groupById = new Map()) {
  return items
    .map((item) => ({
      groupName: clean(
        item.groupName || item.group || item.分组 || groupById.get(item.groupId),
        40,
      ),
      content: clean(item.content || item.内容, 5000),
      meaning: clean(item.meaning || item.释义, 3000),
      example: clean(item.example || item.英文例句, 3000),
      exampleZh: clean(item.exampleZh || item.例句翻译, 3000),
      note: clean(item.note || item.使用注释, 3000),
    }))
    .filter((item) => item.content);
}

/** 解析用户选择的 JSON / Excel(.xls/HTML) / CSV 文件。 */
export async function parseMaterialImportFile(file) {
  if (!file) throw new Error('请选择要导入的文件');
  if (file.size > 12 * 1024 * 1024) throw new Error('导入文件不能超过 12 MB');
  const name = file.name.toLowerCase();
  const text = await file.text();

  if (name.endsWith('.json') || file.type.includes('json')) {
    let raw;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`JSON 解析失败：${error.message}`);
    }
    if (Array.isArray(raw)) {
      return { groups: [], materials: normalizeItems(raw) };
    }
    const sourceGroups = Array.isArray(raw.groups) ? raw.groups : [];
    const groupById = new Map(
      sourceGroups.map((group) => [group.id, clean(group.name, 40)]).filter(([, name]) => name),
    );
    const materials = normalizeItems(raw.materials || raw.items || [], groupById);
    const groups = Array.isArray(raw.groups)
      ? raw.groups.map((group) => ({
          name: clean(group.name, 40),
          sourceId: group.id,
        })).filter((group) => group.name)
      : [];
    return { groups, materials };
  }

  if (name.endsWith('.xlsx')) {
    throw new Error('暂不支持二进制 .xlsx；请在 Excel 中另存为 CSV，或使用本网站导出的 .xls 文件导入');
  }
  if (name.endsWith('.csv') || file.type.includes('csv')) {
    return { groups: [], materials: rowsToItems(parseCsv(text)) };
  }
  if (name.endsWith('.xls') || name.endsWith('.html') || name.endsWith('.htm') || text.includes('<table')) {
    return { groups: [], materials: parseHtmlTable(text) };
  }
  throw new Error('只支持 JSON、CSV 或本网站导出的 Excel(.xls)');
}
