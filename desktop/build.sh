#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
source ./env.sh
if ! command -v cargo >/dev/null; then echo '请先安装 Rust stable 和 Xcode 命令行工具。' >&2; exit 1; fi
# Keep the same signing identity across upgrades. Never silently switch to a
# different certificate (or an ad-hoc signature) if the pinned one expires.
pin=.tools/reposwell-signing.sha1
identities=$(/usr/bin/security find-identity -v -p codesigning | awk '/"Apple Development:/ {print toupper($2)}' | sort -u)
if [[ -f "$pin" ]]; then
  identity=$(cat "$pin")
else
  identity=$identities
fi
if [[ ! "$identity" =~ ^[A-F0-9]{40}$ ]] || ! grep -Fxq "$identity" <<< "$identities"; then
  echo "找不到唯一或已固定的 Apple Development 证书。请检查钥匙串和 $pin，未改用临时签名。" >&2
  exit 1
fi
# Only replace our own build output; never follow a link into /Applications.
name=$(plutil -extract productName raw -o - src-tauri/tauri.conf.json)
version=$(cargo metadata --manifest-path src-tauri/Cargo.toml --locked --no-deps --format-version 1 | plutil -extract packages.0.version raw -o - -)
dest="dist/$name.app"
archive="dist/$name-macOS-arm64.zip"
if [[ "$name" != RepoSwell || -L dist || -L "$dest" || -L "$archive" || -d "$archive" ]]; then
  echo '构建输出路径异常，未覆盖现有文件。' >&2
  exit 1
fi
if [[ -e "$dest" ]]; then
  codesign --verify --strict -R='anchor apple generic and identifier "local.ga.github-assistant.preview"' "$dest"
fi
cli=.tools/node_modules/.bin/tauri
if [[ ! -x "$cli" ]]; then
  npm install --prefix .tools --no-audit --no-fund @tauri-apps/cli@2.13.1
fi
APPLE_SIGNING_IDENTITY="$identity" "$cli" build --bundles app -- --locked
app="src-tauri/target/release/bundle/macos/$name.app"
# Verify the actual bundle, not just the signing tool's exit status.
requirement="anchor apple generic and identifier \"local.ga.github-assistant.preview\" and certificate leaf = H\"$identity\""
codesign --verify --deep --strict -R="$requirement" "$app"
if [[ ! -f "$pin" ]]; then
  printf '%s\n' "$identity" > "$pin"
fi
plist="$app/Contents/Info.plist"
if [[ $(plutil -extract CFBundleShortVersionString raw -o - "$plist") != "$version" ||
      $(plutil -extract CFBundleDisplayName raw -o - "$plist") != "$name" ]]; then
  echo '安装包名称或版本与源码不一致。' >&2
  exit 1
fi
mkdir -p dist
# Stage the archive outside dist. Move (not merge or copy) the signed bundle
# so no stale files or second launchable app remain in the build tree.
zip="${app%.app}.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"
unzip -tq "$zip"
xcrun swift - "$app" "$dest" <<'SWIFT'
import Foundation
let source = URL(fileURLWithPath: CommandLine.arguments[1])
let destination = URL(fileURLWithPath: CommandLine.arguments[2])
let fm = FileManager.default
if fm.fileExists(atPath: destination.path) {
    _ = try fm.replaceItemAt(destination, withItemAt: source, options: .usingNewMetadataOnly)
} else {
    try fm.moveItem(at: source, to: destination)
}
SWIFT
codesign --verify --deep --strict -R="$requirement" "$dest"
mv -f "$zip" "$archive"
printf '%s %s → %s, %s\n' "$name" "$version" "$dest" "$archive"
