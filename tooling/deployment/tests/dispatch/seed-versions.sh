#!/bin/sh
# Only the run's private pairing directory. No management service runs here.
# The keeper reads store.json's default and mounts the matching version directory
# (keeper.mjs resolveSelector and container-specs.mjs versionMounts).
set -eu
umask 077
root=${1:?guest directory}
mode=${2:?smoke mode}
claude=$root/claude-versions/token
version=${3:?Claude version}
mkdir -p "$claude/$version"
printf '%s' 'sk-ant-oat01-smoke-sentinel-token' > "$claude/$version/secret"
printf '{"default":"%s"}' "$version" > "$claude/store.json"
chown -R 1000:1000 "$root/claude-versions"

if [ "$mode" = raw-output ]; then
  # Inert account with a placeholder subject, signature and opaque canary.
  codex=$root/codex-versions/signin
  version=${4:?Codex version}
  mkdir -p "$codex/$version"
  printf '%s' '{"OPENAI_API_KEY":null,"tokens":{"id_token":"eyJhbGciOiJub25lIn0.eyJzdWIiOiJpbmVydC1maXh0dXJlIn0.aW5lcnQ","access_token":"codex-account-canary-5f1e0c9b","refresh_token":"inert"}}' > "$codex/$version/auth.json"
  printf '{"default":"%s"}' "$version" > "$codex/store.json"
  chown -R 1000:1000 "$root/codex-versions"
fi
