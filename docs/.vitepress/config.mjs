// .vitepress/config.mjs
//
// 国际化版本 (locales 标准模式 - 方案 A)：
//   docs/
//     <中文 md/子目录>   ← 中文文档内容直接在根 (root locale)
//     custom/            ← 中文客户原创页 (root locale 下)
//     en/                ← 英文文档内容
//     en/custom/         ← 英文客户原创页 (en locale 下)
//
// 路由布局：
//   /              → root locale (中文) 首页
//   /<doc>...      → 中文文档
//   /custom/...    → 中文客户专属
//   /en/           → 英文 locale 首页
//   /en/...        → 英文文档
//   /en/custom/... → 英文客户专属
//
// 为什么 custom 必须放进对应 locale 目录:
//   VitePress 按 URL 前缀分 locale: /en/* 进 en, 其余进 root.
//   如果 en-custom/ 直接挂根, 它落到 root (中文) locale, sidebar/nav 全是中文.
//   所以英文客户页必须放在 /en/custom/ 下.
//
// 关键点：
//   VitePress locales 自动渲染右上角 🌐 语言切换器，并按当前 URL 前缀
//   决定使用哪一份 themeConfig.nav / sidebar / outline / footer。
//   切换语言时落点 = 该 locale 的根（不做同页 1:1 跳转——这要靠业务侧映射）。
//
import { defineConfig } from 'vitepress'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const docsRoot = path.resolve(__dirname, '..')

// ----------------- 工具 -----------------

function extractTitle(absFile) {
  try {
    const txt = fs.readFileSync(absFile, 'utf8')
    let body = txt
    if (body.startsWith('---')) {
      const end = body.indexOf('\n---', 3)
      if (end > 0) body = body.slice(end + 4)
    }
    const m = body.match(/^\s*#\s+(.+?)\s*$/m)
    if (m) return m[1].trim()
  } catch (e) {}
  return path.basename(absFile, '.md')
}

// 分两阶段（顶级先，子项后）构建 normalizedPath → 源文档顺序索引 i 的映射。
function buildOrderMap(absIndexJson) {
  if (!fs.existsSync(absIndexJson)) return new Map()
  let data
  try { data = JSON.parse(fs.readFileSync(absIndexJson, 'utf8')) } catch { return new Map() }
  const docs = (data && data.documents) || []
  const m = new Map()
  for (let i = 0; i < docs.length; i++) {
    const segs = docs[i].normalizedPath || docs[i].path || []
    if (segs.length !== 1) continue
    if (!m.has(segs[0])) m.set(segs[0], i)
  }
  for (let i = 0; i < docs.length; i++) {
    const segs = docs[i].normalizedPath || docs[i].path || []
    if (segs.length < 2) continue
    let key = segs[0]
    for (let s = 1; s < segs.length; s++) {
      key = `${key}/${segs[s]}`
      if (!m.has(key)) m.set(key, i)
    }
  }
  return m
}

function scanMds(absDir, relPrefix) {
  if (!fs.existsSync(absDir)) return []
  return fs.readdirSync(absDir)
    .filter(f => f.endsWith('.md') && f.toLowerCase() !== 'index.md')
    .sort()
    .map(f => ({
      text: extractTitle(path.join(absDir, f)),
      link: `/${relPrefix}/${f.replace(/\.md$/, '')}`
    }))
}

function scanTree(absDir, relPrefix, orderMap, pathPrefix = '', depth = 0, maxDepth = 8, excludeNames = null) {
  if (!fs.existsSync(absDir) || depth >= maxDepth) return []
  const entries = fs.readdirSync(absDir, { withFileTypes: true })
    .filter(e => !e.name.startsWith('.') && e.name !== 'assets'
                 && !e.name.startsWith('_')
                 && (depth > 0 || !excludeNames || !excludeNames.has(e.name)))

  const groups = new Map()
  for (const e of entries) {
    if (e.isDirectory()) {
      const g = groups.get(e.name) || {}
      g.dir = e
      groups.set(e.name, g)
    } else if (e.name.endsWith('.md') && e.name.toLowerCase() !== 'index.md'
               && !e.name.includes('.bak')) {
      const base = e.name.replace(/\.md$/, '')
      const g = groups.get(base) || {}
      g.mdFile = e
      groups.set(base, g)
    }
  }

  const orderOf = (key) => {
    const full = pathPrefix ? `${pathPrefix}/${key}` : key
    return orderMap.has(full) ? orderMap.get(full) : Number.MAX_SAFE_INTEGER
  }

  const items = []
  const keys = [...groups.keys()].sort((a, b) => {
    const oa = orderOf(a), ob = orderOf(b)
    if (oa !== ob) return oa - ob
    return a.localeCompare(b)
  })
  for (const key of keys) {
    const { mdFile, dir } = groups.get(key)
    const subPathPrefix = pathPrefix ? `${pathPrefix}/${key}` : key
    if (dir && mdFile) {
      const absMd = path.join(absDir, mdFile.name)
      const absDirSub = path.join(absDir, dir.name)
      const relDir = relPrefix ? `${relPrefix}/${dir.name}` : dir.name
      const relMd = relPrefix ? `${relPrefix}/${mdFile.name}` : mdFile.name
      const children = scanTree(absDirSub, relDir, orderMap, subPathPrefix, depth + 1, maxDepth)
      items.push({
        text: extractTitle(absMd),
        link: `/${relMd.replace(/\.md$/, '')}`,
        collapsed: true,
        items: children
      })
    } else if (dir) {
      const absDirSub = path.join(absDir, dir.name)
      const relDir = relPrefix ? `${relPrefix}/${dir.name}` : dir.name
      const children = scanTree(absDirSub, relDir, orderMap, subPathPrefix, depth + 1, maxDepth)
      if (children.length) {
        items.push({
          text: dir.name,
          collapsed: true,
          items: children
        })
      }
    } else if (mdFile) {
      const absMd = path.join(absDir, mdFile.name)
      const relMd = relPrefix ? `${relPrefix}/${mdFile.name}` : mdFile.name
      items.push({
        text: extractTitle(absMd),
        link: `/${relMd.replace(/\.md$/, '')}`
      })
    }
  }
  return items
}

// ----------------- 扫描中英文目录 -----------------

const zhOrder = buildOrderMap(path.join(docsRoot, '_index.json'))
const enOrder = buildOrderMap(path.join(docsRoot, 'en', '_index.json'))
// root 扫描时排除非中文顶级目录 (en / custom / 备份)
const zhRootExclude = new Set(['en', 'custom'])
const zhTree = scanTree(docsRoot, '', zhOrder, '', 0, 8, zhRootExclude)
// en 扫描时排除 en/custom (它由 enCustom 单独提供)
const enRootExclude = new Set(['custom'])
const enTree = scanTree(path.join(docsRoot, 'en'), 'en', enOrder, '', 0, 8, enRootExclude)
const zhCustom  = scanMds(path.join(docsRoot, 'custom'), 'custom')
const enCustom  = scanMds(path.join(docsRoot, 'en', 'custom'), 'en/custom')

const countItems = (items) => items.reduce((n, it) =>
  n + (it.link ? 1 : 0) + (it.items ? countItems(it.items) : 0), 0)
console.log(`[sidebar] zh: ${countItems(zhTree)} pages`)
console.log(`[sidebar] en: ${countItems(enTree)} pages`)
console.log(`[sidebar] zh-custom: ${zhCustom.length} pages`)
console.log(`[sidebar] en-custom: ${enCustom.length} pages`)

// ----------------- locale themeConfig -----------------

// 中文 locale (root) 的 nav / sidebar
const zhThemeConfig = {
  nav: [
    { text: '首页', link: '/' },
    { text: '快速上手', link: zhCustom[0]?.link || '/' },
    { text: '产品文档', link: zhTree[0]?.items?.[0]?.link || zhTree[0]?.link || '/' }
  ],
  sidebar: {
    // root locale: 中文文档 (直接挂在 /) 与客户专属 (/custom/) 共用同一份
    '/': [
      { text: '🌟 客户专属', collapsed: false, items: zhCustom },
      ...zhTree
    ],
    '/custom/': [
      { text: '🌟 客户专属', collapsed: false, items: zhCustom },
      ...zhTree
    ]
  },
  outline: { label: '本页目录' },
  docFooter: { prev: '上一篇', next: '下一篇' },
  returnToTopLabel: '回到顶部',
  sidebarMenuLabel: '菜单',
  darkModeSwitchLabel: '主题',
  lightModeSwitchTitle: '切换到亮色模式',
  darkModeSwitchTitle: '切换到暗色模式',
  langMenuLabel: '切换语言',
  footer: {
    message: '小程序开发文档',
    copyright: 'Copyright © 2026 Acme'
  }
}

// 英文 locale 的 nav / sidebar
const enThemeConfig = {
  nav: [
    { text: 'Home', link: '/en/' },
    { text: 'Get Started', link: enCustom[0]?.link || '/en/' },
    { text: 'Docs', link: enTree[0]?.items?.[0]?.link || enTree[0]?.link || '/en/' }
  ],
  sidebar: {
    '/en/': [
      { text: '🌟 Custom', collapsed: false, items: enCustom },
      ...enTree
    ],
    '/en/custom/': [
      { text: '🌟 Custom', collapsed: false, items: enCustom },
      ...enTree
    ]
  },
  outline: { label: 'On this page' },
  docFooter: { prev: 'Previous', next: 'Next' },
  returnToTopLabel: 'Return to top',
  sidebarMenuLabel: 'Menu',
  darkModeSwitchLabel: 'Appearance',
  langMenuLabel: 'Change language',
  footer: {
    message: 'Mini Program Documentation',
    copyright: 'Copyright © 2026 Acme'
  }
}

// ----------------- config -----------------

export default defineConfig({
  title: 'AcmeMP 文档',
  description: '小程序开发文档',
  cleanUrls: true,
  ignoreDeadLinks: true,
  markdown: {
    html: true,
    attrs: { allowedAttributes: ['id'] },
    lineNumbers: true,
    theme: { light: 'github-light', dark: 'github-dark' }
  },
  vite: { plugins: [] },

  // 顶层 themeConfig：关掉 i18nRouting，让语言切换器直接跳到目标 locale 首页，
  // 不做"当前路径映射"——因为中英目录结构 / 文件名不一致，强行映射会 404。
  themeConfig: {
    i18nRouting: false
  },

  // ─── i18n: root=中文, /en/=英文 ───
  locales: {
    root: {
      label: '简体中文',
      lang: 'zh-CN',
      title: 'AcmeMP 文档',
      description: '小程序开发文档',
      themeConfig: zhThemeConfig
    },
    en: {
      label: 'English',
      lang: 'en-US',
      title: 'AcmeMP Docs',
      description: 'Whitelabel + Custom showcase (full)',
      themeConfig: enThemeConfig
    }
  }
})
