#!/usr/bin/env bash
# Maintainer-only. See RELEASING.md.
#
#   scripts/release.sh <version>   set the version, verify, publish to npm
#   scripts/release.sh --check     verify the current tree; changes no versions, publishes nothing
set -euo pipefail

# Publish order: a package comes after the packages it depends on.
PACKAGES=(
  packages/durable-inbox
  packages/pi-output-store
  packages/discord-remote
  packages/agentic-team
  .
)

die() { echo "release: $*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }
field() { node -p "require('./$1/package.json').$2"; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."

[[ $# -eq 1 ]] || die "usage: scripts/release.sh <version> | --check"
target=$1

if [[ $target != --check ]]; then
  [[ $target =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version must look like 1.2.3"
  [[ $(git branch --show-current) == main ]] || die "not on main"
  npm whoami >/dev/null || die "not logged in; run: npm login"

  # A rerun after a failed publish finds the version already set, with only manifests modified.
  if [[ $(field . version) == "$target" ]]; then
    allowed=(':(exclude).pi' ':(exclude,glob)**/package.json' ':(exclude,glob)**/package-lock.json')
  else
    allowed=(':(exclude).pi')
  fi
  [[ -z $(git status --porcelain -- . "${allowed[@]}") ]] || die "commit or stash your changes first"

  step "Set version $target"
  node - "$target" "${PACKAGES[@]}" <<'EOF'
const fs = require("node:fs");
const [version, ...dirs] = process.argv.slice(2);
const read = (dir) => JSON.parse(fs.readFileSync(`${dir}/package.json`, "utf8"));
const released = new Set(dirs.map((dir) => read(dir).name));
// Unpublished workspaces can pin released ones too.
const others = fs.readdirSync("packages").map((name) => `packages/${name}`).filter((dir) => !dirs.includes(dir));
// Replaces strings in place so the manifests keep their formatting.
for (const dir of [...dirs, ...others]) {
  const path = `${dir}/package.json`;
  const before = fs.readFileSync(path, "utf8");
  let text = before;
  if (dirs.includes(dir)) text = text.replace(/("version":\s*")[^"]*"/, `$1${version}"`);
  for (const [name, range] of Object.entries(read(dir).dependencies ?? {})) {
    if (released.has(name) && range !== "*") text = text.replace(`"${name}": "${range}"`, `"${name}": "${version}"`);
  }
  if (text !== before) fs.writeFileSync(path, text);
}
EOF
fi

step "Install, build and test"
npm install --no-audit --no-fund
npm run build
npm run check

step "Load the packed packages in an isolated Pi"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/packs" "$tmp/app" "$tmp/agent" "$tmp/team" "$tmp/work"
for dir in "${PACKAGES[@]}"; do
  if [[ $dir == . ]]; then
    npm pack --pack-destination "$tmp/packs" >/dev/null
  else
    npm pack -w "$dir" --pack-destination "$tmp/packs" >/dev/null
  fi
done
(cd "$tmp/app" && npm install --legacy-peer-deps --no-audit --no-fund "$tmp"/packs/*.tgz)
for dir in "${PACKAGES[@]}"; do
  [[ $(field "$dir" 'pi ? "yes" : "no"') == yes ]] || continue
  name=$(field "$dir" name)
  (cd "$tmp/work" && echo '{"type":"get_commands"}' |
    PI_CODING_AGENT_DIR="$tmp/agent" PI_TEAM_DIR="$tmp/team" PI_WORKLIST_DIR="$tmp/worklist" \
      timeout 60 pi --mode rpc --no-session --no-extensions -e "$tmp/app/node_modules/$name" >"$tmp/pi.log" 2>&1) ||
    { cat "$tmp/pi.log" >&2; die "$name failed to load"; }
  echo "$name loads"
done

if [[ $target == --check ]]; then
  step "Check passed; nothing published"
  exit 0
fi

step "Publish"
for dir in "${PACKAGES[@]}"; do
  name=$(field "$dir" name)
  if [[ -n $(npm view "$name@$target" version 2>/dev/null || true) ]]; then
    echo "$name@$target is already on npm"
  elif [[ $dir == . ]]; then
    npm publish
  else
    npm publish -w "$dir"
  fi
done

step "Published $target"
echo "Now commit the version change, tag it and push (see RELEASING.md)."
