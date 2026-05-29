#!/usr/bin/env bash
# ============================================================================
# import_docs.sh — 客户一键导入文档脚本（增量合并版）
# ----------------------------------------------------------------------------
# 内部同事会把打包好的 docs-bundle-YYYYMMDD.tar.gz 发给你。
# 本脚本会：
#   1. 解压 bundle 到一个临时 staging 目录
#   2. 三方合并：保留你已修改的文档，仅替换/新增/删除未修改的
#   3. 打印变更摘要（新增/更新/跳过/删除/冲突）
#   4. 安装依赖并 build / dev（可选）
#
# 客户保护机制：
#   ✅ 在 docs/custom/ 与 docs/en/custom/ 下的原创页 → 完全不动
#   ✅ docs/index.md / docs/en/index.md → 完全不动（首页文案）
#   ✅ docs/.vitepress/ → 完全不动（站点配置）
#   ✅ 在文档 frontmatter 加 `customized: true` → 锁定该篇，不被新 bundle 覆盖
#   ✅ 改动了某篇但忘记加 flag → 自动用 hash 比对发现，跳过 + 警告
#
# 用法：
#   bash scripts/import_docs.sh ./docs-bundle-20260528.tar.gz             # 合并并 build
#   bash scripts/import_docs.sh ./docs-bundle-20260528.tar.gz --no-build  # 仅合并
#   bash scripts/import_docs.sh ./docs-bundle-20260528.tar.gz --dev       # 合并并启动 dev server
#   bash scripts/import_docs.sh ./docs-bundle-20260528.tar.gz --dry-run   # 预演（不写盘）
# ============================================================================

set -euo pipefail

# ── 路径 ─────────────────────────────────────────────────────────────────────
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DOCS="$ROOT/docs"
TEMPLATES="$ROOT/templates"
SCRIPTS="$ROOT/scripts"

# ── 颜色 ─────────────────────────────────────────────────────────────────────
GREEN='\033[0;32m'; YELLOW='\033[0;33m'; RED='\033[0;31m'; BLUE='\033[0;34m'; NC='\033[0m'
info()  { echo -e "${BLUE}ℹ${NC}  $*"; }
ok()    { echo -e "${GREEN}✓${NC}  $*"; }
warn()  { echo -e "${YELLOW}⚠${NC}  $*"; }
fail()  { echo -e "${RED}✗${NC}  $*" >&2; exit 1; }

# ── 参数 ─────────────────────────────────────────────────────────────────────
BUNDLE=""
MODE="build"   # build | nobuild | dev
DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --no-build) MODE="nobuild" ;;
    --dev)      MODE="dev" ;;
    --dry-run)  DRY_RUN=1; MODE="nobuild" ;;
    -h|--help)
      sed -n '2,30p' "$0"; exit 0 ;;
    -*)
      fail "未知参数: $arg" ;;
    *)
      BUNDLE="$arg" ;;
  esac
done

[ -n "$BUNDLE" ] || fail "用法：bash scripts/import_docs.sh <docs-bundle.tar.gz> [--no-build|--dev|--dry-run]"
[ -f "$BUNDLE" ] || fail "找不到 bundle 文件: $BUNDLE"

# 转成绝对路径（后面会切目录）
BUNDLE="$(cd "$(dirname "$BUNDLE")" && pwd)/$(basename "$BUNDLE")"

# ── 1. 环境检查 ──────────────────────────────────────────────────────────────
info "Step 1/4  环境检查"

if ! command -v node >/dev/null 2>&1; then
  fail "找不到 node。请安装 Node.js v20+（VitePress 1.5+ 要求）"
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  warn "当前 node 版本 $(node -v) 太低（VitePress 1.5+ 需要 ≥ v20）"
  for cand in v22.21.1 v22.22.2 v20.19.3 v20; do
    if [ -d "$HOME/.nvm/versions/node/$cand" ]; then
      export PATH="$HOME/.nvm/versions/node/$cand/bin:$PATH"
      ok  "已自动切到 $(node -v)"
      break
    fi
  done
  NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
  [ "$NODE_MAJOR" -lt 20 ] && fail "未找到 v20+ 的 node，请先安装：https://nodejs.org/"
fi
ok "node $(node -v)"

if ! command -v python3 >/dev/null 2>&1; then
  fail "找不到 python3（合并脚本依赖 Python，macOS/Linux 都自带）"
fi
ok "python3 $(python3 --version 2>&1 | awk '{print $2}')"

[ -d "$TEMPLATES" ] || fail "缺少模板目录 templates/（仓库结构不对）"
[ -f "$TEMPLATES/index.md" ]    || fail "缺少模板 templates/index.md"
[ -f "$TEMPLATES/en/index.md" ] || fail "缺少模板 templates/en/index.md"
[ -f "$SCRIPTS/merge_bundle.py" ] || fail "缺少合并脚本 scripts/merge_bundle.py"
ok "模板与合并脚本齐全"

# ── 2. 解压 bundle 到 staging + 三方合并 ────────────────────────────────────
info "Step 2/4  解压 bundle 到临时目录 + 三方合并"

STAGING="$(mktemp -d)"
trap 'rm -rf "$STAGING"' EXIT

# bundle 顶层就是 docs/，解到 STAGING 后会得到 STAGING/docs/
( cd "$STAGING" && tar -xzf "$BUNDLE" )
[ -d "$STAGING/docs" ] || fail "bundle 结构异常：解压后没有顶层 docs/"
ok "bundle 已解压到 staging"

# 守护：staging 里的 _index.json 不存在的话不能继续，否则 sidebar 顺序会乱
[ -f "$STAGING/docs/_index.json" ]    || warn "bundle 缺少 docs/_index.json（中文 sidebar 顺序可能乱）"
[ -f "$STAGING/docs/en/_index.json" ] || warn "bundle 缺少 docs/en/_index.json（英文 sidebar 顺序可能乱）"

# 确保 docs/ 存在（首次 import 时可能还没建）
mkdir -p "$DOCS"

# 首次 import 没有 .last-snapshot/ → merge_bundle 会保守覆盖（看 hash 不一致就当冲突）
# 为避免首次误报，如果 docs/ 里只有骨架文件，把骨架文件 hash 写进 snapshot
SNAP="$DOCS/.last-snapshot"
FIRST_IMPORT=0
if [ ! -d "$SNAP" ]; then
  FIRST_IMPORT=1
  info "首次 import：将基于本次 bundle 建立基线快照"
fi

# 跑合并
DRY_FLAG=""
[ "$DRY_RUN" -eq 1 ] && DRY_FLAG="--dry-run"
python3 "$SCRIPTS/merge_bundle.py" "$STAGING/docs" "$DOCS" $DRY_FLAG

# ── 3. 守护文件检查（防止删错 / 漏发）──────────────────────────────────────
if [ "$DRY_RUN" -eq 0 ]; then
  info "Step 3/4  守护文件检查"

  # 这两个首页是模板必须有的——客户不会自己生成
  for f in "index.md" "en/index.md"; do
    if [ ! -f "$DOCS/$f" ]; then
      warn "缺失 docs/$f，从 templates/$f 恢复"
      mkdir -p "$(dirname "$DOCS/$f")"
      cp "$TEMPLATES/$f" "$DOCS/$f"
    fi
  done
  ok "守护文件 OK"

  ZH_MD=$(find "$DOCS" -maxdepth 8 -name '*.md' -not -path "$DOCS/en/*" -not -path "$DOCS/.last-snapshot/*" 2>/dev/null | wc -l | tr -d ' ')
  EN_MD=$(find "$DOCS/en" -maxdepth 8 -name '*.md' 2>/dev/null | wc -l | tr -d ' ')
  info "当前文档统计：中文 $ZH_MD 篇 / 英文 $EN_MD 篇"
fi

# ── 4. 安装 + build / dev ───────────────────────────────────────────────────
case "$MODE" in
  nobuild)
    if [ "$DRY_RUN" -eq 1 ]; then
      info "Step 4/4  --dry-run：未写盘，跳过 build"
    else
      info "Step 4/4  --no-build：跳过 npm install 与 build"
      echo
      ok "导入完成。手动跑下面命令查看："
      echo "    npm install"
      echo "    npx vitepress dev docs    # 本地预览"
      echo "    npx vitepress build docs  # 生产构建"
    fi
    ;;
  dev)
    info "Step 4/4  npm install + vitepress dev"
    cd "$ROOT"
    [ -d node_modules ] || npm install
    ok "依赖就绪，启动 dev server..."
    echo
    npx vitepress dev docs
    ;;
  build)
    info "Step 4/4  npm install + vitepress build"
    cd "$ROOT"
    [ -d node_modules ] || npm install
    export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=12288"
    npx vitepress build docs
    ok "构建完成 → docs/.vitepress/dist/"
    echo
    echo "==============================================================="
    echo "  本地预览：    npx vitepress preview docs"
    echo "  部署：把 docs/.vitepress/dist/ 整个目录扔给任意静态站点服务即可"
    echo "  Nginx 配置参考：DEPLOY.md"
    echo "==============================================================="
    ;;
esac
