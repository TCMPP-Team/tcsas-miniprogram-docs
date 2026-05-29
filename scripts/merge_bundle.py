#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
merge_bundle.py — 三方合并：把新 bundle 合入 docs/，保护客户已修改的文档

工作流：
    1. 把 NEW_BUNDLE 解压到一个 staging 目录（newdocs/）
    2. 扫描当前 DOCS 下的每篇 .md，判断是否「已被客户修改」：
         - 强信号：frontmatter 里 customized: true
         - 弱信号：与 .last-snapshot/ 中对应文件 hash 不一致（客户改了但没标 flag）
    3. 对比 newdocs vs DOCS，按规则合并（详见下方 STRATEGY）
    4. 写入新的 .last-snapshot/（用 newdocs 内容做下次比对的基线）
    5. 输出变更报告

策略：
    | 情况                           | 动作                              |
    |--------------------------------|-----------------------------------|
    | 新 bundle 有, 客户没有         | 新增（复制过来）                  |
    | 新 bundle 有, 客户没改         | 更新（用新 bundle 覆盖）          |
    | 新 bundle 有, 客户改过(flag)   | 跳过（保留客户版本）              |
    | 新 bundle 有, 客户改过(hash)   | 跳过 + 冲突警告                   |
    | 新 bundle 没有, 客户没改       | 删除                              |
    | 新 bundle 没有, 客户改过       | 保留（提示）                      |
    | docs/custom/ 下的文件          | 完全不动                          |
    | docs/index.md, docs/en/index.md| 完全不动（首页客户自定义）        |
    | _index.json / _summary.json    | 用新 bundle 覆盖（导出元数据）    |
    | .vitepress/                    | 完全不动（配置）                  |
    | assets/                        | 用新 bundle 覆盖（图片资源）      |

用法：
    python3 scripts/merge_bundle.py <new-docs-dir> <current-docs-dir> [--dry-run]

约定：
    new-docs-dir   : bundle 解压后的 docs/（staging）
    current-docs-dir : 仓库里的 docs/
    --dry-run      : 只打印不动文件
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, List, Set


# ── 常量 ─────────────────────────────────────────────────────────────────────

# 这些路径在 docs/ 根下完全不参与合并（客户的领地）
PROTECTED_DIRS = {"custom", ".vitepress", ".last-snapshot"}
PROTECTED_FILES = {"index.md"}  # 注意 en/ 下的 index.md 单独处理

# 这些是导出元数据，每次都用新 bundle 的（客户不会去改它们）
METADATA_FILES = {"_index.json", "_summary.json"}

# frontmatter 里这个字段为 truthy → 视为客户已修改
CUSTOMIZED_FLAG = "customized"

# 颜色
class C:
    G = "\033[0;32m"
    Y = "\033[0;33m"
    R = "\033[0;31m"
    B = "\033[0;34m"
    DIM = "\033[2m"
    NC = "\033[0m"


# ── 工具 ─────────────────────────────────────────────────────────────────────

def md5_of(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


_FM_RE = re.compile(r"^---\s*\n(.*?)\n---\s*\n", re.DOTALL)


def has_customized_flag(path: Path) -> bool:
    """检查 frontmatter 里有没有 customized: true / yes / 1"""
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except Exception:
        return False
    m = _FM_RE.match(text)
    if not m:
        return False
    fm = m.group(1)
    # 简易解析：`customized: true|yes|1|True|"true"` 都算
    pattern = re.compile(
        rf"^\s*{CUSTOMIZED_FLAG}\s*:\s*[\"']?(true|yes|1|on)[\"']?\s*(#.*)?$",
        re.IGNORECASE | re.MULTILINE,
    )
    return bool(pattern.search(fm))


def iter_md_files(root: Path) -> List[Path]:
    """遍历 root 下所有 md 文件，相对路径列表"""
    if not root.exists():
        return []
    return sorted(p for p in root.rglob("*.md") if p.is_file())


def is_protected(rel: Path) -> bool:
    """判断相对路径是否落在受保护区"""
    parts = rel.parts
    if not parts:
        return False
    # docs/custom/* / docs/.vitepress/* / docs/.last-snapshot/*
    if parts[0] in PROTECTED_DIRS:
        return True
    # docs/en/custom/*
    if len(parts) >= 2 and parts[0] == "en" and parts[1] in PROTECTED_DIRS:
        return True
    # docs/index.md
    if len(parts) == 1 and parts[0] in PROTECTED_FILES:
        return True
    # docs/en/index.md
    if len(parts) == 2 and parts[0] == "en" and parts[1] in PROTECTED_FILES:
        return True
    return False


# ── 报告 ─────────────────────────────────────────────────────────────────────

@dataclass
class Report:
    added:    List[Path] = field(default_factory=list)  # 新 bundle 有，客户没有
    updated:  List[Path] = field(default_factory=list)  # 客户没改，按新 bundle 覆盖
    skipped_flag: List[Path] = field(default_factory=list)  # frontmatter 标了 customized
    skipped_hash: List[Path] = field(default_factory=list)  # 没标 flag 但 hash 变了（冲突）
    deleted:  List[Path] = field(default_factory=list)  # 上游下架且客户没改
    kept:     List[Path] = field(default_factory=list)  # 上游下架但客户改过
    metadata: List[Path] = field(default_factory=list)  # _index.json 等
    assets:   int = 0  # assets/ 同步的文件数

    def print_summary(self) -> None:
        def sec(label, items, color):
            n = len(items)
            print(f"  {color}{label:14}{C.NC} {n:>4} 篇")
            if 0 < n <= 8:
                for p in items:
                    print(f"    {C.DIM}- {p}{C.NC}")
            elif n > 8:
                for p in items[:5]:
                    print(f"    {C.DIM}- {p}{C.NC}")
                print(f"    {C.DIM}... 另 {n - 5} 篇{C.NC}")

        print()
        print(f"{C.B}━━━━━ 合并摘要 ━━━━━{C.NC}")
        sec("✅ 新增",      self.added,        C.G)
        sec("🔄 更新",      self.updated,      C.G)
        sec("🛡️  跳过(标记)", self.skipped_flag, C.Y)
        sec("⚠️  跳过(改动)", self.skipped_hash, C.R)
        sec("❌ 删除",      self.deleted,      C.DIM)
        sec("🤝 保留",      self.kept,         C.Y)
        sec("📋 元数据",    self.metadata,     C.B)
        print(f"  {C.B}🖼️  资源{C.NC}        {self.assets:>4} 个文件 (assets/)")

        if self.skipped_hash:
            print()
            print(f"{C.R}⚠️  以下文档客户做过修改但没有标记 customized: true{C.NC}")
            print(f"{C.R}   本次更新已跳过这些文档（保留客户版本）{C.NC}")
            print(f"{C.R}   如要采纳上游新版本，请先备份再删除该文件，下次 import 即可拉新{C.NC}")
            print(f"{C.R}   如要锁定客户版本，请在文档 frontmatter 加：customized: true{C.NC}")


# ── 主流程 ───────────────────────────────────────────────────────────────────

def merge(new_dir: Path, cur_dir: Path, dry_run: bool = False) -> Report:
    snap_dir = cur_dir / ".last-snapshot"
    rep = Report()

    # 收集两边的所有 md（相对路径）
    new_set: Set[Path] = {p.relative_to(new_dir) for p in iter_md_files(new_dir)}
    cur_set: Set[Path] = {p.relative_to(cur_dir) for p in iter_md_files(cur_dir)}

    # 过滤掉受保护区——它们不参与合并
    new_set = {p for p in new_set if not is_protected(p)}
    cur_set_unprotected = {p for p in cur_set if not is_protected(p)}

    # ── 处理 .md ─────────────────────────────────────────────────────────
    all_keys = new_set | cur_set_unprotected
    for rel in sorted(all_keys):
        new_path = new_dir / rel
        cur_path = cur_dir / rel
        snap_path = snap_dir / rel

        in_new = rel in new_set
        in_cur = rel in cur_set_unprotected

        if in_new and not in_cur:
            # 新增
            rep.added.append(rel)
            if not dry_run:
                cur_path.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(new_path, cur_path)
            continue

        if in_new and in_cur:
            # 两边都有：判断客户是否改过
            if has_customized_flag(cur_path):
                rep.skipped_flag.append(rel)
                continue

            # 没标 flag → 用 hash 比
            cur_hash = md5_of(cur_path)
            new_hash = md5_of(new_path)
            snap_hash = md5_of(snap_path) if snap_path.exists() else None

            if cur_hash == new_hash:
                # 内容已一致，无需动
                continue

            if snap_hash is None:
                # 没快照，无法判断客户是否改过 → 保守覆盖
                rep.updated.append(rel)
                if not dry_run:
                    shutil.copy2(new_path, cur_path)
            elif cur_hash == snap_hash:
                # 客户没改过（与上次发出去的一致），新版不同 → 更新
                rep.updated.append(rel)
                if not dry_run:
                    shutil.copy2(new_path, cur_path)
            else:
                # 客户改了（cur ≠ snap），新版也变了 → 冲突，跳过
                rep.skipped_hash.append(rel)
            continue

        if not in_new and in_cur:
            # 上游下架了
            if has_customized_flag(cur_path):
                rep.kept.append(rel)
                continue
            # 看 hash 决定是不是客户作品
            snap_hash = md5_of(snap_path) if snap_path.exists() else None
            cur_hash = md5_of(cur_path)
            if snap_hash is None:
                # 不知道是不是客户原创 → 保守保留
                rep.kept.append(rel)
            elif cur_hash == snap_hash:
                # 跟上次发出去的一致，没改过 → 删
                rep.deleted.append(rel)
                if not dry_run:
                    cur_path.unlink()
            else:
                # 客户改过 → 保留
                rep.kept.append(rel)

    # ── 处理元数据 _index.json / _summary.json（中英都有）──────────────────
    for sub in ("", "en"):
        for fname in METADATA_FILES:
            rel = Path(sub) / fname if sub else Path(fname)
            new_path = new_dir / rel
            cur_path = cur_dir / rel
            if new_path.exists():
                rep.metadata.append(rel)
                if not dry_run:
                    cur_path.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(new_path, cur_path)

    # ── 处理 assets/ 资源（图片等，整目录覆盖式同步）────────────────────────
    for sub in ("", "en"):
        new_assets = (new_dir / sub / "assets") if sub else (new_dir / "assets")
        cur_assets = (cur_dir / sub / "assets") if sub else (cur_dir / "assets")
        if not new_assets.exists():
            continue
        # 复制新 bundle 里的所有 asset 文件
        for src in new_assets.rglob("*"):
            if src.is_file():
                dst = cur_assets / src.relative_to(new_assets)
                if not dry_run:
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dst)
                rep.assets += 1

    # ── 处理空目录：清掉删完文件后留下的空文件夹 ─────────────────────────
    if not dry_run:
        for sub in cur_dir.rglob("*"):
            if sub.is_dir() and is_protected(sub.relative_to(cur_dir)):
                continue
        # 倒序遍历，从最深开始删
        for sub in sorted(
            (p for p in cur_dir.rglob("*") if p.is_dir()),
            key=lambda p: -len(p.parts),
        ):
            rel = sub.relative_to(cur_dir)
            if is_protected(rel):
                continue
            try:
                if not any(sub.iterdir()):
                    sub.rmdir()
            except OSError:
                pass

    # ── 写新快照 ─────────────────────────────────────────────────────────
    if not dry_run:
        if snap_dir.exists():
            shutil.rmtree(snap_dir)
        snap_dir.mkdir(parents=True, exist_ok=True)
        for src in iter_md_files(new_dir):
            rel = src.relative_to(new_dir)
            if is_protected(rel):
                continue
            dst = snap_dir / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
        # 也存一份 metadata 到 snapshot（虽然不用比，但留着方便排查）
        for sub in ("", "en"):
            for fname in METADATA_FILES:
                rel = Path(sub) / fname if sub else Path(fname)
                src = new_dir / rel
                if src.exists():
                    dst = snap_dir / rel
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dst)

    return rep


def main() -> int:
    ap = argparse.ArgumentParser(description="三方合并：bundle → docs/")
    ap.add_argument("new_dir", type=Path, help="新 bundle 解压后的 docs/ 目录")
    ap.add_argument("cur_dir", type=Path, help="仓库里的 docs/ 目录")
    ap.add_argument("--dry-run", action="store_true", help="只打印不动文件")
    args = ap.parse_args()

    if not args.new_dir.is_dir():
        print(f"{C.R}✗{C.NC} 找不到 new_dir: {args.new_dir}", file=sys.stderr)
        return 2
    if not args.cur_dir.is_dir():
        print(f"{C.R}✗{C.NC} 找不到 cur_dir: {args.cur_dir}", file=sys.stderr)
        return 2

    if args.dry_run:
        print(f"{C.Y}[dry-run]{C.NC} 不会写盘\n")

    rep = merge(args.new_dir, args.cur_dir, dry_run=args.dry_run)
    rep.print_summary()
    return 0


if __name__ == "__main__":
    sys.exit(main())
