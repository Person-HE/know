#!/usr/bin/env bash
# 逐字核对：手记里的代码块是否真的来自仓库源码。
# 用法：bash _audit/verbatim_check.sh 域01-向量的度量口径与嵌入/④存储与SQL.md
# 判据：把 md 里 ```python / ```sql / ```text 代码块中的「有意义行」（≥12 字符、
# 不是注释/空行/纯符号）逐条在仓库源文件里找**整行精确匹配**（grep -Fqx）。
# 匹配不到的行打印出来 = 可能是改写或编造，必须人工看。
set -u
cd "$(dirname "$0")/.." || exit 2
DOC="${1:?用法: verbatim_check.sh <手记文件相对路径>}"
TMP="$(mktemp)"
awk '/^```/{inb=!inb; next} inb{print}' "$DOC" | awk 'length($0)>=12' \
  | grep -vE '^\s*($|#|--|//|"""|\.\.\.|【)' > "$TMP"

total=0; miss=0
while IFS= read -r line; do
  total=$((total+1))
  if ! grep -rFqx --include='*.py' --include='*.sql' --include='*.md' --include='*.toml' \
       --exclude-dir='实战手记' --exclude-dir=.venv --exclude-dir=__pycache__ --exclude-dir=.git \
       -- "$line" src tests scripts practice pyproject.toml ../docs docs 2>/dev/null; then
    miss=$((miss+1))
    printf 'MISS %s\n' "$line"
  fi
done < "$TMP"
rm -f "$TMP"
printf 'checked=%s unmatched=%s\n' "$total" "$miss"
