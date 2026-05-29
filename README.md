# Mini Program Docs

> 小程序开发文档站点（VitePress）模板。

本仓库是文档站点的**骨架**，包含 VitePress 配置、主题、首页、部署脚本。
真正的文档内容通过**离线文档包**（`docs-bundle-YYYYMMDD.tar.gz`）按需导入。

---

## 三步上手

### 1. 克隆并安装依赖

```bash
git clone <repo-url>
cd mini-program-docs
npm install
```

> 需要 Node.js **v20 或以上**（VitePress 1.5+ 要求）。
> 如果本地用 nvm：`nvm use 20`。

### 2. 导入文档包

把对方提供的 `docs-bundle-YYYYMMDD.tar.gz` 放到本机任意位置，然后跑：

```bash
bash scripts/import_docs.sh ~/Downloads/docs-bundle-20260528.tar.gz
```

脚本会自动：
- 解压新文档到临时目录
- **三方合并**：保护你已修改的文档，仅替换/新增/删除未修改的（详见下文「定制与增量更新」）
- 检查关键文件齐全
- `npm install` + `npx vitepress build docs`

跑完之后构建产物在 `docs/.vitepress/dist/`，可以直接部署。

**仅合并不构建**：

```bash
bash scripts/import_docs.sh <bundle.tar.gz> --no-build
```

**预演（不写盘，看下会有哪些变化）**：

```bash
bash scripts/import_docs.sh <bundle.tar.gz> --dry-run
```

### 3. 本地预览或部署

```bash
# 本地预览（构建后）
npx vitepress preview docs

# 或开发模式实时预览
npx vitepress dev docs
```

部署：把 `docs/.vitepress/dist/` 整个目录上传到任意静态站点服务（Nginx / Caddy / 对象存储 / Vercel / Netlify）。

详细部署配置请见 [DEPLOY.md](./DEPLOY.md)。

---

## 目录结构

```
mini-program-docs/
├── package.json                  # npm 依赖
├── render.mjs                    # 自定义渲染辅助
├── .gitignore
├── README.md                     # 本文件
├── DEPLOY.md                     # 部署说明
├── scripts/
│   └── import_docs.sh            # 文档包导入脚本
├── templates/                    # 首页模板（守护用，不要删）
│   ├── index.md
│   └── en/index.md
└── docs/
    ├── .vitepress/
    │   ├── config.mjs            # VitePress 配置
    │   └── theme/                # 主题（含 anchor patch、表格缩放等）
    ├── index.md                  # 中文首页（可改）
    ├── en/index.md               # 英文首页（可改）
    ├── custom/                   # 自定义页（中文，进站点的额外内容）
    │   ├── 客户案例.md
    │   └── 快速上手.md
    └── en/custom/                # 自定义页（英文）
        ├── Customer-Cases.md
        └── Quick-Start.md
```

## 定制与增量更新

import 脚本采用**三方合并**：每次导入新 bundle 时，会保留你的修改，只替换/新增/删除未修改的文档。

### 三种保护机制

| 你的操作 | 是否会被新 bundle 覆盖 | 说明 |
|---|---|---|
| 在 `docs/custom/` 或 `docs/en/custom/` 下新建文件 | ❌ 永不覆盖 | 客户原创页的领地 |
| 修改 `docs/index.md` / `docs/en/index.md` | ❌ 永不覆盖 | 首页文案 |
| 修改 `docs/.vitepress/config.mjs` / 主题 | ❌ 永不覆盖 | 站点配置 |
| **修改导出文档**（如 `docs/代码接入指引/Android.md`），并在文件头加 `customized: true` | ❌ 锁定该篇 | **推荐做法** |
| 修改导出文档但忘记加 `customized: true` | ❌ 跳过 + 警告 | 脚本用 hash 自动检测，避免误覆盖 |
| 没动过的导出文档 | ✅ 会按新 bundle 更新 | 正常更新流程 |
| 上游已下架但你没改过的文档 | ✅ 会被删除 | 跟上游保持一致 |
| 上游已下架但你改过的文档 | ❌ 保留 | 由你决定是否删 |

### 如何锁定一篇文档

在该 .md 文件最顶部加上 frontmatter：

```markdown
---
customized: true
---

# 文档标题（你的定制版）

正文……
```

这样下次 import 时，该篇会被显式跳过（脚本输出 `🛡️ 跳过(标记)`）。

### 变更摘要

每次 import 跑完后，脚本会打印类似这样的摘要：

```
━━━━━ 合并摘要 ━━━━━
  ✅ 新增              3 篇
  🔄 更新             12 篇
  🛡️  跳过(标记)        5 篇
  ⚠️  跳过(改动)        1 篇    ← 你改过但没标 flag，已保护
  ❌ 删除              2 篇
  🤝 保留              1 篇    ← 上游下架但你改过，保留
  📋 元数据             4 篇
  🖼️  资源        1245 个文件 (assets/)
```

如果出现 `跳过(改动)`，说明有文档被你修改过但没标 flag，脚本帮你保留了。如果你确认这篇内容不要了，想拿上游新版本：删掉该文件，下次 import 即会重新拉。

### 内部机制（看一眼即可）

import 时脚本会把**当前发出去的 bundle 内容**作为基线快照存到 `docs/.last-snapshot/`（已加入 .gitignore）。下次 import 用「快照 vs 当前文件」的 hash 比对判断你是否改过；用「快照 vs 新 bundle」判断上游是否更新。这就是「三方合并」的来源。

---

## 常见操作

### 更新文档

直接重新跑 `bash scripts/import_docs.sh <new-bundle.tar.gz>`，脚本会做**增量合并**——保留你的修改，仅同步未修改的文档。详见上面「定制与增量更新」一节。

### 修改单篇导出文档

如果你想自定义某一篇导出文档（例如 `docs/代码接入指引/Android.md`），**强烈建议**在文件头加 `customized: true`：

```markdown
---
customized: true
---

# Android（你的定制版）
```

这样下次 import 时不会被新 bundle 覆盖。

### 添加自定义页

在 `docs/custom/` 或 `docs/en/custom/` 下直接新建 `*.md` 即可。这两个目录是「客户领地」，import 永不动它们。

### 修改导航 / 主题

编辑 `docs/.vitepress/config.mjs` 或 `docs/.vitepress/theme/index.mts`。

### 修改首页

编辑 `docs/index.md`（中文）/ `docs/en/index.md`（英文）。
> 注意：`templates/` 下的同名文件是守护备份，建议同步修改，以便脚本恢复时不会回退到旧版。

---

## 系统要求

| 项 | 要求 |
|---|---|
| Node.js | ≥ v20 |
| 磁盘空间 | 文档包约 200 MB，解压后 + node_modules 大约 1.5 GB |
| 内存 | build 阶段建议 ≥ 16 GB（脚本会自动设 `NODE_OPTIONS=--max-old-space-size=12288`） |

---

## License

视交付协议而定。
