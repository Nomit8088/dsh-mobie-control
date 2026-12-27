#!/usr/bin/env bash
# Run from the repository root on a disposable Linux Docker host. Never push to an external repository.
set -euo pipefail
: "${DOCKER_HOST:?set an isolated local Docker socket}"
[[ $DOCKER_HOST == unix:///* && $DOCKER_HOST != unix:///var/run/docker.sock && $DOCKER_HOST != unix:///run/docker.sock ]]
[[ -z ${DOCKER_CONTEXT:-} && -z $(docker ps -aq) ]]
[[ $(docker network inspect -f '{{(index .IPAM.Config 0).Gateway}}' bridge) == 172.31.91.1 ]]
base=${1:?supply a locally built P2 Bot image ID}
[[ $base =~ ^sha256:[0-9a-f]{64}$ ]]
[[ $(docker image inspect -f '{{index .Config.Labels "io.cetus.upgrade-gate"}}' "$base") == v1 ]]
work=$(mktemp -d)
repo=127.0.0.1:5500/cetus-drill
nonce=$(openssl rand -hex 8)
mkdir -p "$work/packages" "$work/deploy/bot-runtime"
for package in bot-runtime mobile-protocol; do
  mkdir "$work/packages/$package"
  cp -r "packages/$package/lib" "packages/$package/package.json" "$work/packages/$package/"
done
cp deploy/bot-runtime/{entrypoint,restore-point,backup-sqlite,connector-keys}.mjs "$work/deploy/bot-runtime/"
# Only the throwaway build context gets fixture versions. Keep production metadata unchanged.
printf 'FROM %s\nCOPY packages /opt/cetus-bot/packages\nCOPY deploy /opt/cetus-bot/deploy\n' "$base" > "$work/Dockerfile"
for version in 1.0.0 1.1.0 1.2.0; do
  node --input-type=module - "$work" "$version" <<'JS'
import fs from 'node:fs';
const [, , root, version] = process.argv;
const pkg = `${root}/packages/bot-runtime/package.json`;
fs.writeFileSync(pkg, JSON.stringify({ ...JSON.parse(fs.readFileSync(pkg)), version }));
fs.writeFileSync(`${root}/packages/bot-runtime/lib/drill-build.js`, `export const version = '${version}';\n`);
JS
  if [[ $version == 1.2.0 ]]; then
    # Damage only the fixture marker to prove restore actually replaces startup-window data.
    cat > "$work/deploy/bot-runtime/entrypoint.mjs" <<'JS'
import { writeFileSync } from 'node:fs';
writeFileSync('/var/lib/cetus-bot/drill-sentinel', 'failed-candidate');
throw new Error('controlled startup failure');
JS
  fi
  tag="$repo:$nonce-$version"
  docker build --pull=false -t "$tag" "$work" >&2
  docker push "$tag" >&2
  docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$tag" | grep -E '^127\.0\.0\.1:5500/cetus-drill@sha256:[a-f0-9]{64}$'
done
