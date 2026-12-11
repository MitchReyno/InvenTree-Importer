// The credential containers' mounts, read from the provisioning scripts' own `docker run` lines
// (design decisions 3 and 7): each mounts its directories by name, never their common parent, and
// only the management containers reach the turn keeper's retire socket.
const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')

const BRIDGE = resolve(__dirname, '../deployment/bridge')

/** The `start <role> <container> …` command for `container`, its continuation lines joined. */
function startCommand(script, container) {
  const text = readFileSync(resolve(BRIDGE, script), 'utf8').replace(/\\\n\s*/g, ' ')
  const line = text
    .split('\n')
    .find((candidate) => candidate.startsWith(`start `) && candidate.includes(` ${container} `))
  assert.ok(line, `${script} starts ${container}`)
  return line
}

/** Each `--mount` of a command: its source (with `$dir/` dropped), target and whether read-only. */
function mounts(command) {
  return [...command.matchAll(/--mount "type=bind,src=([^,]+),dst=([^,"]+)(,readonly)?"/g)].map(
    ([, src, dst, readonly]) => ({
      src: src.replace(/^\$dir\//, ''),
      dst,
      readonly: Boolean(readonly),
    }),
  )
}

const RETIRE = '/run/bench-turn-keeper-retire'

test('Claude management mounts its versions, its store, the egress and the retire socket by name, with no network', () => {
  const command = startCommand('personal-claude.sh', 'bench-claude-management')
  assert.match(command, /--network=none/)
  assert.match(command, /-e NODE_USE_ENV_PROXY=1 -e HTTPS_PROXY=http:\/\/127\.0\.0\.1:14316/)
  assert.deepEqual(mounts(command), [
    { src: 'guest', dst: '/run/bench-pair', readonly: true },
    { src: 'egress', dst: '/run/egress', readonly: true },
    { src: 'claude-store', dst: '/run/claude-store', readonly: false },
    { src: 'claude-versions', dst: '/run/claude-versions', readonly: false },
    { src: RETIRE, dst: RETIRE, readonly: true },
  ])
})

test("Claude's catalogue reads the versions read-only, and nothing of Codex's", () => {
  const command = startCommand('personal-claude.sh', 'bench-claude-catalog')
  assert.match(command, /--network=none/)
  const sources = mounts(command).map((mount) => mount.src)
  assert.deepEqual(sources.sort(), ['claude-versions', 'egress', 'guest'])
  assert.ok(mounts(command).find((mount) => mount.src === 'claude-versions').readonly)
})

test('Codex management mounts its versions and thread store by name, never Claude’s, with no network', () => {
  const command = startCommand('personal-codex.sh', 'bench-codex-management')
  assert.match(command, /--network=none/)
  assert.deepEqual(mounts(command), [
    { src: 'guest', dst: '/run/bench-pair', readonly: true },
    { src: 'codex-egress', dst: '/run/egress', readonly: true },
    { src: 'codex-state', dst: '/run/codex-state', readonly: false },
    { src: 'codex-versions', dst: '/run/codex-versions', readonly: false },
    { src: 'codex-threads/subscription', dst: '/run/codex-threads', readonly: false },
    { src: RETIRE, dst: RETIRE, readonly: true },
  ])
})

test('no credential container mounts a common parent, or the other provider’s versions', () => {
  for (const [script, containers] of [
    [
      'personal-claude.sh',
      ['bench-claude-egress', 'bench-claude-management', 'bench-claude-catalog'],
    ],
    ['personal-codex.sh', ['bench-codex-egress', 'bench-codex-management']],
  ]) {
    const other = script.includes('claude') ? 'codex-' : 'claude-'
    for (const container of containers) {
      for (const { src } of mounts(startCommand(script, container))) {
        assert.notEqual(src, '$dir', `${container} mounts the installation's root`)
        assert.ok(!src.startsWith(other), `${container} mounts ${src}`)
      }
    }
  }
})

/** Runs `replace-containers.sh` against a fake `limactl` whose containers mount `mounts`. */
function replaceContainers(mounts, name) {
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const { spawnSync } = require('node:child_process')
  const bin = mkdtempSync(join(tmpdir(), 'replace-'))
  try {
    writeFileSync(
      join(bin, 'limactl'),
      `#!/bin/sh\ncase "$*" in *inspect*) printf '%s ' ${mounts.map((m) => `'${m}'`).join(' ')}; exit 0;; *) echo "removed" >&2; exit 0;; esac\n`,
    )
    chmodSync(join(bin, 'limactl'), 0o755)
    return spawnSync(
      'bash',
      [resolve(BRIDGE, 'replace-containers.sh'), 'bench-agent-test', '/var/tmp/guest', name],
      { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' },
    )
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
}

test('replacing a management container accepts the retire socket mount, and nothing else outside', () => {
  const own = ['/var/tmp/guest/guest', '/var/tmp/guest/claude-versions']
  const replaced = replaceContainers([...own, RETIRE], 'bench-claude-management')
  assert.equal(replaced.status, 0, replaced.stderr)
  assert.match(replaced.stderr, /removed/)
  for (const [mounts, name] of [
    [[...own, RETIRE], 'bench-claude-catalog'],
    [[...own, '/run/elsewhere'], 'bench-claude-management'],
  ]) {
    const refused = replaceContainers(mounts, name)
    assert.equal(refused.status, 4, `${name}: ${refused.stderr}`)
    assert.match(refused.stderr, /vm_guest_service_conflict/)
  }
})
