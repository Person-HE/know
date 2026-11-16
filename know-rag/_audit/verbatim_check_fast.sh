#!/usr/bin/env bash
# verbatim_check_fast.sh —— verbatim_check.sh 的批处理版：一次建库、一次比对。
# 判据与慢版相同：md 代码块里的「有意义行」（≥12 字符、非注释/空行/纯符号/【】占位）
# 必须在仓库源文件里有**整行精确匹配**；对不上的逐条打印出来人工看。
# 用法：bash _audit/verbatim_check_fast.sh 实战手记/域01-*/①*.md
set -u
cd "$(dirname "$0")/.." || exit 2
DOCS=("$@")
[ ${#DOCS[@]} -eq 0 ] && { echo "用法: verbatim_check_fast.sh <手记文件...>"; exit 2; }

LIB="$(mktemp)"
find src tests scripts practice -type f \( -name '*.py' -o -name '*.toml' \) -print0 2>/dev/null \
  | xargs -0 cat 2>/dev/null > "$LIB"
# 设计文档里抄过的真码也算「有出处」，但要区别报告，所以另建一份
DOC_LIB="$(mktemp)"
find ../docs docs -type f -name '*.md' -print0 2>/dev/null | xargs -0 cat 2>/dev/null > "$DOC_LIB"

for DOC in "${DOCS[@]}"; do
  T="$(mktemp)"
  awk '/^```/{inb=!inb; next} inb{print}' "$DOC" | awk 'length($0)>=12' \
    | grep -vE '^[[:space:]]*($|#|--|//|"""|\.\.\.|【)' > "$T"
  total=$(wc -l < "$T")
  echo "===== $DOC (checked=$total)"
  n_src=0; n_doc=0
  while IFS= read -r line; do
    if ! grep -Fqx -- "$line" "$LIB"; then
      if grep -Fqx -- "$line" "$DOC_LIB"; then
        n_doc=$((n_doc+1))
        printf 'DOCONLY %s\n' "$line"
      else
        n_src=$((n_src+1))
        printf 'MISS    %s\n' "$line"
      fi
    fi
  done < "$T"
  rm -f "$T"
  printf 'unmatched_in_code=%s unmatched_only_in_docs=%s\n' "$n_src" "$n_doc"
done
rm -f "$LIB" "$DOC_LIB"
