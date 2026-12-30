#!/usr/bin/env bash
# Puts one system's files (in out/) in this version's release, which the first of the two makes. Run by app-on.yml.
#   release.sh <installer> <update> <computers the update is for...>
set -euo pipefail
name="$1" update="$2"; shift 2
version="$(sed -n 's/^version = "\(.*\)"/\1/p' app/Cargo.toml | head -1)"
tag="app-v$version"
there="$(gh release view "$tag" --json assets --jq '.assets[].name' 2>/dev/null || true)"
if grep -qxF "$name" <<< "$there"; then echo "$name is in $tag already"; exit 0; fi
files=("out/$name")
if [ "$name" != "$update" ]; then files+=("out/$update"); fi

# latest.json is what installed apps look at (app/src/update.rs): the other system's part in it stays
before="$(mktemp -d)/latest.json"
if grep -qxF latest.json <<< "$there"; then gh release download "$tag" -p latest.json -O "$before"; else echo '{}' > "$before"; fi
jq --arg version "$version" --arg date "$(date -u +%FT%TZ)" --rawfile signature "out/$update.sig" \
  --arg url "https://github.com/$GITHUB_REPOSITORY/releases/download/$tag/$update" '
  {$version, pub_date: (.pub_date // $date),
   platforms: ((.platforms // {}) + ([$ARGS.positional[] | {(.): {$url, $signature}}] | add))}' \
  "$before" --args "$@" > latest.json
cat latest.json
if [ -z "$there" ]; then
  gh release create "$tag" "${files[@]}" latest.json --target "$GITHUB_SHA" --title "Game Stats $version" --notes-file app/RELEASE.md
else
  gh release upload "$tag" "${files[@]}"
  gh release upload "$tag" latest.json --clobber # (last: what it points at has to be there first)
fi
