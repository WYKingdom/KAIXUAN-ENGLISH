# 凯旋英语 · KAIXUAN ENGLISH

<p align="center">
  <img src="assets/brand.png" alt="凯旋英语 KAIXUAN ENGLISH" width="340" />
</p>

<p align="center">
  <a href="https://github.com/WYKingdom/KAIXUAN-ENGLISH"><img src="https://img.shields.io/badge/GitHub-WYKingdom%2FKAIXUAN--ENGLISH-181717?style=flat-square&logo=github&logoColor=white" alt="GitHub 仓库" /></a>
  <img src="https://img.shields.io/badge/Version-1.0-2563eb?style=flat-square" alt="Version 1.0" />
  <img src="https://img.shields.io/badge/Language-JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black" alt="编程语言：JavaScript" />
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 18+" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-16a34a?style=flat-square" alt="License: AGPL-3.0" /></a>
  <img src="https://img.shields.io/badge/Local--First-Privacy-7C3AED?style=flat-square" alt="Local-first" />
</p>

**凯旋英语（KAIXUAN ENGLISH）** 是运行在本地的高考英语作文 AI 批改网页：从应用文、读后续写的逐句批改，到写作练习、素材积累、拍照 OCR 与学习档案，让每一次落笔都看得见进步。

<p align="center">
  <a href="#功能特性">功能特性</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#截图和演示">截图和演示</a> ·
  <a href="#项目结构">项目结构</a> ·
  <a href="#开源协议">开源协议</a> ·
  <a href="#支持作者">支持作者</a>
</p>

---

## 功能特性

- **作文批改**：应用文（15 分）与读后续写（25 分），按**浙江省**新高考阅卷标准逐句批注，给出分项评分、扣分复盘、高分替换词、万能句与一句话建议。
- **两种模型来源**：DeepSeek 云端与本地 OpenAI-compatible 模型（Ollama / LM Studio / vLLM / llama.cpp 等）随时切换；未配置模型时自动进入演示模式。
- **图片 OCR**：题目、作文与两段续写都支持拍照或上传图片、站内裁剪；优先调用当前来源的视觉模型，失败时自动回退本地 Tesseract.js。
- **写作练习**：单句与分段练习，支持 AI 动态出题、草稿自动恢复、计时器和平均用时统计。
- **素材库**：内置 73 条地道表达，支持分组、搜索、收藏、AI 整理、JSON / Excel 导入导出与 PDF 导出。
- **查词与词汇**：顶部导航有道查词、英文内容悬停查词、手机点击查词；支持英汉 / 英英切换和发音。
- **首页内容**：200+ CET-6 / IELTS / TOEFL 考纲词汇和 40 条每日金句，可按需联网扩充。
- **学习档案**：多用户隔离、正式作文与练习历史、相同题目合并、搜索、完整报告、得分趋势与练习计时。
- **Token 用量**：按 DeepSeek 云端 / 本地模型 / 各模型统计调用次数、Token、预估费用以及平均、最近生成速度。
- **个性化与适配**：4 套主题、字号调节、本地背景音乐、插件开关；电脑与手机浏览器均可使用。
- **隐私与安全**：学习数据保存在本机；API Key 与本地访问令牌使用 AES-256-GCM 加密存储，`config.json` 中不含明文或 `apiKey` 字段。

---

## 快速开始

### 环境要求

- Node.js **18 或更高版本**（推荐 20+）。
- 现代浏览器：Chrome / Edge / Safari / Firefox。
- Windows 可直接双击脚本启动；其他系统使用终端。
- **无需 `npm install`、无需数据库、无需构建**。

### 1. 启动网站

Windows 用户双击项目目录中的 **`启动网站.bat`**（或 `start.bat`）；如果系统弹出安全提示，选择允许 / 运行即可。

其他系统在项目目录执行：

```bash
node server.js
```

启动成功后终端会打印访问地址，例如：

```text
本机访问：http://127.0.0.1:5174
手机访问：http://192.168.x.x:5174（手机与电脑需在同一 Wi-Fi）
```

打开终端打印的地址即可（默认端口为 **5174**；如果改过 `config.json` 中的 `app.port`，请以本次实际打印的地址为准）。

> 纯文本版步骤也已同步更新：[快速上手.txt](快速上手.txt)。

### 2. 配置 AI 模型

点击页面右上角 **设置 → 常规设置 → 模型连接配置**：

- **DeepSeek 云端**：填入 DeepSeek API Key，点击「保存配置」。Key 可在 [DeepSeek 开放平台](https://platform.deepseek.com/api_keys) 申请。
- **本地部署模型**：展开「本地部署模型」，填写服务地址和模型名称。支持 Ollama / LM Studio / vLLM / llama.cpp 等 OpenAI-compatible 服务。访问令牌（可选）在面板收起时也会显示，可单独填写后点击「保存令牌」；其余配置在展开区修改后点击「保存本地配置」。
- **演示模式**：暂不配置模型也可以直接打开网站，此时会进入演示模式。
- 提示词主要针对 DeepSeek 云端模型调试；更换为其他模型时，批改和出题效果可能因模型能力而异。

### 3. 云端模型费用提示

> [!IMPORTANT]
> **云端模型服务需要自费，但通常很便宜。** 本项目本身免费开源，不收取任何费用，也不代付模型费用。选择 DeepSeek 云端模型后，API 会按 Token 用量向 DeepSeek 平台计费，需要先在 DeepSeek 开放平台开通 / 充值；单次高考英语作文批改通常花费很低，具体价格与实际扣费以 DeepSeek 平台和你的账单为准。
>
> 使用本地部署模型不会产生云端 API 费用，但需要自备本地服务或相应硬件。

### 4. 手机访问

让手机和电脑连接同一个 Wi-Fi（手机热点也可以），在手机浏览器打开终端打印的「手机访问」地址即可。手机浏览器可以直接拍照上传作文，批改更方便。

如果手机打不开，请检查电脑防火墙是否允许 Node.js 访问局域网。

### 5. 数据与隐私

- 批改历史、练习进度、素材库、用户、Token 用量、草稿和设置都保存在本机；素材、历史、用户与用量写入 `data/` 下的本地文件，偏好、草稿和练习进度保存在浏览器本地存储，背景音乐保存在 IndexedDB。
- 除调用所选模型服务（如 DeepSeek）和有道查词外，其余功能均在本机 / 局域网运行；使用云端模型批改或识图时，相关文字或图片会发送到所选模型服务，使用本地模型则不会离开本机。
- DeepSeek API Key 与本地访问令牌使用 **AES-256-GCM** 加密保存，不会以明文写入 `config.json`。密文在 `data/.runtime-cache.json` 中，字段名伪装为 `digest`（DeepSeek）和 `cursor`（本地令牌）。
- 加密密钥默认保存在项目目录之外的本机用户目录：Windows 为 `%LOCALAPPDATA%\kaixuan-english\vault.key`，macOS / Linux 为 `~/.config/kaixuan-english/vault.key`（或 `$XDG_CONFIG_HOME` 下）。也可用 `KAIXUAN_VAULT_KEY_FILE` 指定位置，或用 `KAIXUAN_VAULT_KEY` 提供 32 字节密钥。
- 换电脑或换 Windows 账号时，如需保留已保存的 Key，请同时迁移 `vault.key`；如果没有迁移，在新环境设置页重新填写即可。请勿分享或上传 `data/.runtime-cache.json`、`vault.key` 或含真实密钥的配置文件。

更详细的配置说明、OCR、提示词、备份与常见问题见 **[docs/guide.md](docs/guide.md)**。

---

## 截图和演示

> 以下均为 Version 1.0 在本地实际运行的界面截图。本项目不提供在线托管演示，按上方步骤启动后即可体验完整功能；未配置模型时自动进入演示模式。

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/home.png" alt="凯旋英语首页" width="100%" />
      <br />
      <sub>首页 · 随机考纲词汇、每日金句、有道查词与快捷入口</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/practice.png" alt="作文练习" width="100%" />
      <br />
      <sub>作文练习 · 素材积累、单句练习与分段练习</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/grade-application.png" alt="应用文批改" width="100%" />
      <br />
      <sub>应用文批改 · 题目与正文双输入区，支持拍照与上传图片</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/grade-continuation.png" alt="读后续写批改" width="100%" />
      <br />
      <sub>读后续写批改 · Para 1 / Para 2 分开书写与上传</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/materials.png" alt="素材积累" width="100%" />
      <br />
      <sub>素材积累 · 73 条内置地道表达，可分组、搜索与导出</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/settings-about.png" alt="关于页面" width="100%" />
      <br />
      <sub>设置 · 关于（Version 1.0 与 GitHub 仓库入口）</sub>
    </td>
  </tr>
</table>

### 演示模式

即使还没有 API Key，也可以先启动网站体验界面与流程。配置 DeepSeek 云端或本地模型后，即可进行真实的 AI 批改、练习出题、素材整理与题目补全。

---

## 项目结构

```text
凯旋英语/
├── README.md                    # 项目介绍与快速开始
├── 快速上手.txt                 # 纯文本版快速上手
├── LICENSE                      # AGPL-3.0 许可证
├── 启动网站.bat / start.bat     # Windows 启动脚本
├── server.js                    # 本地服务：静态资源、模型代理、配置与加密凭据迁移
├── config.json                  # 模型地址、提示词等配置（不含 API Key）
├── package.json                 # 项目元数据与测试脚本
├── wechat-pay-sponsor.jpg       # 微信收款码
├── assets/
│   ├── brand.png                # 页头 Logo + 网站图标
│   ├── css/style.css            # 全部样式、4 套主题与响应式
│   ├── js/
│   │   ├── app.js               # 入口、路由、页头、播放器
│   │   ├── api.js               # 前端 API 封装
│   │   ├── components.js        # 批改结果、词典结果等共享组件
│   │   ├── plugins.js           # 插件注册表
│   │   ├── word-helper.js       # 悬停 / 点击查词
│   │   ├── views/               # 首页、批改、练习、素材、设置页面
│   │   └── ...
│   └── ranks/                   # 8 张段位贴图及来源说明
├── lib/
│   ├── credential-vault.js      # AES-256-GCM 凭据加密缓存与本机密钥管理
│   ├── grading-stability.js     # 重批一致性：原文对齐、修订判定、建议保护
│   └── model-providers.js       # 云端 / 本地模型来源校验与 URL 规范化
├── data/
│   ├── materials.json           # 素材库
│   ├── history.json             # 按用户保存的批改 / 练习历史
│   ├── users.json               # 本地学习用户
│   ├── usage.json               # Token 用量与速度统计
│   ├── vocabulary.json          # 首页词库 + 离线查词兜底
│   ├── quotes.json              # 每日金句
│   ├── grade-cache.json         # 运行时生成：批改结果缓存（可删除）
│   └── .runtime-cache.json      # 运行时生成：加密凭据缓存（勿分享）
├── docs/
│   ├── guide.md                 # 完整使用指南
│   └── screenshots/             # README 截图
├── tests/                       # 稳定性、评分、用量、设置、凭据加密测试
└── vendor/
    ├── fonts/                   # 本地手写体 / 花体字体
    └── tesseract/               # 本地 OCR 运行时与英文模型
```

`data/.runtime-cache.json` 中的 `digest` / `cursor` 都是 AES-256-GCM 密文；`data/grade-cache.json` 和 `.runtime-cache.json` 均不会通过静态服务器对外提供。

---

## 开源协议

本项目以 **GNU Affero General Public License v3.0（AGPL-3.0）** 开源，Copyright © 2026 WYKingdom。

- 你可以自由使用、学习、修改和分发本项目。
- 分发修改后的版本，或将其作为网络服务提供给用户时，须遵守 AGPL-3.0 的源代码开放等义务。
- **禁止将本项目或其衍生作品闭源商用。**
- 完整协议文本见 [LICENSE](LICENSE)，官方说明见 [GNU AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html)。

### 第三方资源与许可

- [Tesseract.js](https://github.com/naptha/tesseract.js) — Apache-2.0，本地 OCR 运行时；许可证随文件保存在 `vendor/tesseract/`。
- Tesseract 英文训练数据来自 `tessdata`，许可证见 Tesseract 项目。
- 手写体 / 花体字体来自 Google Fonts（SIL Open Font License），文件位于 `vendor/fonts/`。
- 有道词典查询接口与释义内容版权归有道所有，此项目仅作个人学习用途。
- DeepSeek API 使用需遵守 DeepSeek 平台服务条款。
- 「王者荣耀」段位贴图保存在 `assets/ranks/`，段位名称与图像版权归腾讯 / 《王者荣耀》所有；本项目与其没有关联，仅作非商业的本地学习反馈装饰，来源说明见 `assets/ranks/README.md`。

> AI 批改结果仅供学习参考，不代表官方阅卷结果；请以学校、考试院及官方评分标准为准。

---

## 支持作者

如果这个项目对你有帮助，觉得还不错的话，不妨请作者喝杯奶茶 ☕

<p align="center">
  <img src="wechat-pay-sponsor.jpg" alt="微信收款码" width="260" />
  <br />
  <sub>微信扫码 · 随心支持 · 打赏完全自愿</sub>
</p>

每一份支持都会用于项目的持续更新与维护，谢谢你！如果暂时不方便打赏，点一个 **Star** 也是很好的鼓励。

---

**祝每一次落笔，都写成凯旋。**
