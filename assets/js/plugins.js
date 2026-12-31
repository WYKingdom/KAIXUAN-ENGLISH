/**
 * 轻量插件注册表
 * ------------------------------------------------------------
 * 每个插件都是一个可开关的前端能力。要新增插件，只需在此追加一项，
 * 并在使用处通过 ctx.isPluginEnabled('id') 判断即可；设置页会自动渲染开关。
 * 注意：插件只影响前端体验，不涉及服务端权限。
 */
export const PLUGIN_REGISTRY = [
  {
    id: 'dictionary',
    name: '有道词典查词',
    description: '主页查词、素材编辑时推荐释义。关闭后仍保留本地 CET-6 随机词卡。',
    icon: 'book',
    defaultEnabled: true,
  },
  {
    id: 'examples',
    name: '双语例句扩展',
    description: '查词结果中展示更多有道双语例句；关闭后只显示释义与短语。',
    icon: 'message',
    defaultEnabled: true,
  },
  {
    id: 'ocr',
    name: '图片 OCR 识别',
    description: '识别作文照片中的英文并自动转录。首次识别需加载约 10 MB 本地 OCR 资源。',
    icon: 'image',
    defaultEnabled: true,
  },
  {
    id: 'music',
    name: '背景音乐',
    description: '允许上传本地音频作为练习背景音乐，并显示迷你播放器。',
    icon: 'music',
    defaultEnabled: true,
  },
  {
    id: 'materialAI',
    name: 'AI 整理素材',
    description: '一键加入素材时，由当前选中的 AI 模型自动判断分组、润色表达、生成释义、例句和注释；关闭后会直接放入“未分组”。',
    icon: 'sparkles',
    defaultEnabled: true,
  },
  {
    id: 'practiceTimer',
    name: '练习计时器',
    description: '在单句 / 分段练习中显示正计时或倒计时，可暂停、重置，并在设置中查看平均用时。',
    icon: 'clock',
    defaultEnabled: true,
  },
  {
    id: 'historySummary',
    name: '续写题目概括',
    description: '在读后续写历史中显示题目概括。',
    icon: 'message',
    defaultEnabled: true,
  },
];

const CUSTOM_KEY = 'kaixuan.customPlugins.v1';

function readCustomPlugins() {
  try {
    const list = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]');
    return Array.isArray(list)
      ? list.filter((item) => item && item.id && item.name)
      : [];
  } catch {
    return [];
  }
}

function writeCustomPlugins(list) {
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(list));
  } catch (error) {
    console.warn('[插件] 保存自定义插件失败：', error);
  }
}

/** 内置插件 + 用户自定义插件。 */
export function getAllPlugins() {
  return [
    ...PLUGIN_REGISTRY,
    ...readCustomPlugins().map((plugin) => ({
      ...plugin,
      custom: true,
      icon: plugin.icon || 'puzzle',
    })),
  ];
}

export function addCustomPlugin({ name, description }) {
  const cleanName = String(name || '').trim().slice(0, 30);
  if (!cleanName) throw new Error('插件名称不能为空');
  const list = readCustomPlugins();
  if (getAllPlugins().some((plugin) => plugin.name === cleanName)) {
    throw new Error('这个插件名称已经存在');
  }
  const plugin = {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: cleanName,
    description: String(description || '').trim().slice(0, 160) || '自定义功能开关',
    icon: 'puzzle',
    defaultEnabled: true,
    custom: true,
  };
  list.push(plugin);
  writeCustomPlugins(list);
  return plugin;
}

export function removeCustomPlugin(id) {
  writeCustomPlugins(readCustomPlugins().filter((plugin) => plugin.id !== id));
}

/** 给外部 AI 的插件开发提示词，可一键复制。 */
export function buildPluginPrompt() {
  return `你是一名熟悉原生 JavaScript / ES Modules 的前端工程师。请为本地网站「凯旋英语」开发一个前端插件。

项目背景：
- 无构建步骤，直接用浏览器 ES Modules；入口 assets/js/app.js，页面视图在 assets/js/views/。
- 插件注册表：assets/js/plugins.js 中的 PLUGIN_REGISTRY，每一项包含 { id, name, description, icon, defaultEnabled }。
- 设置页会自动读取 getAllPlugins() 并渲染开关；开关状态由 assets/js/store.js 的 settings.plugins[id] 保存。
- 业务代码通过 ctx.isPluginEnabled('插件id') 判断插件是否启用；核心服务端在 server.js，配置和提示词在 config.json。
- 项目要求：本地优先、移动端适配、不使用打包器、不引入不必要依赖、不破坏现有主题与数据文件。

请输出：
1. 需要修改/新增的文件完整代码；
2. 在 plugins.js 注册表中增加的插件定义；
3. 如涉及数据，请说明存储位置与兼容旧数据的迁移方式；
4. 一段可执行的测试步骤（桌面 + 手机）。
要求插件功能单一、可开关、失败时不阻塞主流程，并保持现有 UI 风格统一。`;
}

/** 根据注册表生成默认开关状态。 */
export function defaultPluginState() {
  return Object.fromEntries(getAllPlugins().map((plugin) => [plugin.id, plugin.defaultEnabled]));
}

export function getPluginMeta(id) {
  return getAllPlugins().find((plugin) => plugin.id === id);
}
