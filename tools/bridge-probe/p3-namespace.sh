#!/usr/bin/env bash
# Run from the checkout root. Only the throwaway user/network/mount namespaces see these addresses.
set -euo pipefail
umask 077
test "$#" -eq 1 || { test "$#" -eq 2 && test "$2" = market; }
runtime=$(realpath -e "$1")
nodebin=$(dirname "$(realpath -e "$(command -v node)")")
test -x "$nodebin/pnpm"
test -f "$runtime/lib/profile-boot.js"
mkdir -p .tmp
scratch=$(mktemp -d "$PWD/.tmp/p3-host.XXXXXXXX")
printf '%s\n' "Evidence directory $scratch"
if [ "${2:-}" = market ]; then
  # Keep only the event log. The throwaway Git history, private keys, npm caches and
  # profiles are fixtures, never evidence to be checked in or shared.
  cleanup_market() {
    test "$(realpath -e "$scratch")" = "$scratch" || return 1
    test "$(dirname "$scratch")" = "$PWD/.tmp" || return 1
    [[ "$(basename "$scratch")" =~ ^p3-host\.[[:alnum:]]{8}$ ]] || return 1
    shopt -s dotglob nullglob
    for item in "$scratch"/*; do
      if [ "$item" != "$scratch/events.jsonl" ]; then rm -rf --one-file-system -- "$item"; fi
    done
  }
  trap cleanup_market EXIT
fi
printf '127.0.0.1 localhost gateway.fixture.example.com\n' > "$scratch/hosts"
unshare --user --map-root-user --net --mount --pid --fork --mount-proc --kill-child \
  env -i HOME="$scratch" PATH="$nodebin:/usr/bin:/bin:/usr/sbin" LANG=C.UTF-8 \
  bash -euc '
    mount --make-rprivate /
    mount --bind "$HOME/hosts" /etc/hosts
    ip link set lo up
    ip link add cetus0 type dummy
    ip link set cetus0 up
    ip addr add 100.80.1.9/32 dev cetus0
    test -z "$(ip route show default)"
    exec node tools/bridge-probe/p3-host.mjs "$1" "$2"
  ' -- "$runtime" "${2:-step0}"
