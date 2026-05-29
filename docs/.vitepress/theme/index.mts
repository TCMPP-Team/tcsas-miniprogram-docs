// 自定义主题入口：扩展默认主题，注入 medium-zoom 给所有正文 <img> 加点击放大。
//
// 触发器：仅在 `.vp-doc img` 命中（vitepress 默认 doc 容器），并跳过显式带 .no-zoom
// class 的图片（保留作者手动 opt-out 能力）。
//
// 路由切换：VitePress 是 SPA，路由切换不会走完整页面刷新，必须 watch route.path
// 在 nextTick 后重新初始化 medium-zoom，否则新页的图无法放大。
//
// z-index 与 sidebar：VitePress 默认 sidebar/nav z-index 在 30~60 区间，
// medium-zoom 默认 z-index 较低，会出现 sidebar 漏出、图片被裁的问题。
// 通过 enhanceApp 注入全局 CSS 把 zoom overlay 与 zoomed image 抬到 9999。
//
// UUID / 大小写锚点跳转修复（2026-05-28）：
// 文档里常见两类同页 anchor 不滚动：
//   (a) heading id 是 UUID（如 "7ea3a92b-..."），CSS 选择器规范规定
//       id 选择器 `#xxx` 中 xxx 不能以数字开头，VitePress 用 querySelector 时
//       会抛 SyntaxError，导致点 `[文字](#UUID)` 不滚动。
//   (b) 源 md 写 `[Animation](#Animation)` 大写，markdown-it-anchor 默认把
//       heading slug 化为小写 `animation`，href 与实际 id 大小写不匹配。
// 这里在客户端用 getElementById + 大小写不敏感扫描兜底滚动，统一规避。
import DefaultTheme from 'vitepress/theme'
import mediumZoom from 'medium-zoom'
import { onMounted, watch, nextTick } from 'vue'
import { useRoute } from 'vitepress'
import 'medium-zoom/dist/style.css'
import './zoom.css'
import './table.css'

// 把当前 URL hash 解析成纯 id 字符串（去掉 # + decodeURI）
function getHashId(): string {
  if (typeof window === 'undefined') return ''
  const raw = window.location.hash.slice(1)
  if (!raw) return ''
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

// 在页面里查找 hash 对应的元素：
// 1) 先用 getElementById 精确匹配（绕开 querySelector 对数字开头 id 的 SyntaxError）
// 2) 否则做"大小写不敏感"匹配——文档里大量 [Animation](#Animation) 大写链接，
//    但 markdown-it-anchor 默认把 heading slug 化为小写，会出现 href 大小写与
//    实际 id 不一致的情况。
// 3) 最后兜底用 name 属性匹配（极少数老式 <a name="x">）
function findHashTarget(id: string): HTMLElement | null {
  if (!id) return null
  let el = document.getElementById(id)
  if (el) return el
  // 大小写不敏感：在 .vp-doc / main 范围内扫一次带 id 的元素
  const lower = id.toLowerCase()
  const scope = document.querySelector('main') || document.body
  const candidates = scope.querySelectorAll<HTMLElement>('[id]')
  for (const c of Array.from(candidates)) {
    if (c.id && c.id.toLowerCase() === lower) return c
  }
  // 兜底：<a name="x">
  const named = document.getElementsByName(id)
  if (named && named.length) return named[0] as HTMLElement
  return null
}

// 用 getElementById 兜底滚动（绕开 querySelector 对数字开头 id 的 SyntaxError）
function scrollToHashId(): void {
  const id = getHashId()
  if (!id) return
  const el = findHashTarget(id)
  if (!el) return
  // 给 VitePress 的 SPA 渲染留点时间
  requestAnimationFrame(() => {
    el.scrollIntoView({ behavior: 'auto', block: 'start' })
  })
}

// 全局点击拦截：只处理"同页面 hash-only"链接，避开 VitePress 默认 router 的
// querySelector('#'+hash) 路径
function installHashLinkPatch(): void {
  if (typeof window === 'undefined') return
  if ((window as any).__hashIdPatchInstalled) return
  ;(window as any).__hashIdPatchInstalled = true

  document.addEventListener(
    'click',
    (e) => {
      const t = e.target as HTMLElement | null
      if (!t) return
      const a = t.closest('a') as HTMLAnchorElement | null
      if (!a) return
      const href = a.getAttribute('href') || ''
      if (!href.startsWith('#')) return
      // 仅当目标 id 以非 ASCII-letter 起头（最常见就是数字）时，走兜底
      // 兜底也兼容字母开头，统一接管最稳。
      const id = decodeURIComponent(href.slice(1))
      if (!id) return
      const el = findHashTarget(id)
      if (!el) return
      e.preventDefault()
      // 同步更新 URL（用实际 id，可能与 href 大小写不同）
      history.pushState(null, '', '#' + el.id)
      requestAnimationFrame(() => {
        el.scrollIntoView({ behavior: 'auto', block: 'start' })
      })
    },
    // 捕获阶段，确保抢在 VitePress / vue-router 之前处理
    true
  )

  // 进入页面时若已带 hash，主动滚一次
  if (window.location.hash) {
    setTimeout(scrollToHashId, 0)
  }
  // 浏览器前进/后退也兜底
  window.addEventListener('hashchange', scrollToHashId)
  window.addEventListener('popstate', scrollToHashId)
}

export default {
  extends: DefaultTheme,
  setup() {
    const route = useRoute()
    const init = () => {
      mediumZoom('.vp-doc img:not(.no-zoom)', {
        background: 'rgba(0, 0, 0, 0.85)',
        margin: 48,
      })
    }
    onMounted(() => {
      init()
      installHashLinkPatch()
    })
    watch(
      () => route.path,
      () => nextTick(() => {
        init()
        // 路由切换后若新页 URL 带 hash，再兜底滚一次
        if (typeof window !== 'undefined' && window.location.hash) {
          scrollToHashId()
        }
      })
    )
  },
}

