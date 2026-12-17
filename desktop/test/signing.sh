#!/bin/bash
# Check two different builds without launching either app or reading credentials.
set -euo pipefail
if [[ $# != 2 ]]; then
  echo '用法：bash test/signing.sh 旧版.app 新版.app' >&2
  exit 2
fi
requirement() {
  codesign -d -r- "$1" 2>&1 | sed -n 's/^designated => //p'
}
code_hash() {
  codesign -dv --verbose=4 "$1" 2>&1 | sed -n 's/^CDHash=//p'
}
for app in "$@"; do
  codesign --verify --strict --deep -R='anchor apple generic and identifier "local.ga.github-assistant.preview"' "$app"
done
old=$(code_hash "$1")
new=$(code_hash "$2")
if [[ -z "$old" || -z "$new" || "$old" == "$new" ]]; then
  echo '请使用两个代码签名哈希不同的构建。' >&2
  exit 1
fi
old_rule=$(requirement "$1")
new_rule=$(requirement "$2")
[[ -n "$old_rule" && -n "$new_rule" ]]
codesign --verify -R="$old_rule" "$2"
codesign --verify -R="$new_rule" "$1"
echo '两个不同构建均满足对方的 macOS 签名身份要求。'
