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
  assert.deepEqual(sources.sort(), [
    'claude-versions',
    'claude-versions/key/checks',
    'egress',
    'guest',
  ])
  assert.ok(mounts(command).find((mount) => mount.src === 'claude-versions').readonly)
})

test('Codex management mounts its versions and thread store by name, never Claude’s, with no network', () => {
  const command = startCommand('personal-codex.sh', 'bench-codex-management')
  assert.match(command, /--network=none/)
  assert.deepEqual(mounts(command), [
    { src: 'guest', dst: '/run/bench-pair', readonly: true },
    { src: 'codex-egress', dst: '/run/egress', readonly: true },
    { src: 'codex-management-egress', dst: '/run/management-egress', readonly: true },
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

/**
 * Runs a bridge script against a fake `limactl` that records each guest command in `calls`. Every
 * named container exists, mounting `mounts`, until `docker rm -f` removes it. `listing` sets how
 * `docker ps` answers: `normal`, `absent` (no container exists), `error` (the daemon fails every
 * listing), `error after removal`, or `kept` (a removal that leaves the containers listed).
 * `sleep` is a no-op, so retries don't wait.
 */
function runBridge(script, args, { mounts = [], listing = 'normal' } = {}) {
  const {
    mkdtempSync,
    writeFileSync,
    chmodSync,
    rmSync,
    readFileSync,
    existsSync,
  } = require('node:fs')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const { spawnSync } = require('node:child_process')
  const bin = mkdtempSync(join(tmpdir(), 'bridge-'))
  try {
    writeFileSync(
      join(bin, 'limactl'),
      `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_STATE/calls"
case "$*" in
  *" ps --all "*)
    if [ "$FAKE_LISTING" = error ]; then echo 'Cannot connect to the Docker daemon' >&2; exit 1; fi
    if [ -e "$FAKE_STATE/removed" ]; then
      if [ "$FAKE_LISTING" = 'error after removal' ]; then echo 'daemon error' >&2; exit 1; fi
      if [ "$FAKE_LISTING" != kept ]; then exit 0; fi
    fi
    if [ "$FAKE_LISTING" = absent ]; then exit 0; fi
    for arg in "$@"; do
      case "$arg" in name=*) name=\${arg#name=^/}; printf '%s\\n' "\${name%\\$}";; esac
    done
    exit 0;;
  *" inspect "*) printf '%s ' $FAKE_MOUNTS; exit 0;;
  *" rm -f "*) touch "$FAKE_STATE/removed"; echo removed >&2; exit 0;;
  *) exit 0;;
esac
`,
    )
    writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n')
    chmodSync(join(bin, 'limactl'), 0o755)
    chmodSync(join(bin, 'sleep'), 0o755)
    const result = spawnSync('bash', [resolve(BRIDGE, script), ...args], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_STATE: bin,
        FAKE_LISTING: listing,
        FAKE_MOUNTS: mounts.join(' '),
      },
      encoding: 'utf8',
    })
    const callsFile = join(bin, 'calls')
    const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n') : []
    return { ...result, calls }
  } finally {
    rmSync(bin, { recursive: true, force: true })
  }
}

/** Runs `replace-containers.sh` for `name`, whose container mounts `mounts`. */
function replaceContainers(mounts, name, options = {}) {
  return runBridge('replace-containers.sh', ['bench-agent-test', '/var/tmp/guest', name], {
    mounts,
    ...options,
  })
}

const listings = (calls) => calls.filter((call) => call.includes(' ps --all '))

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

test('a container Docker confirms absent is left alone, with nothing removed', () => {
  const replaced = replaceContainers([], 'bench-claude-management', { listing: 'absent' })
  assert.equal(replaced.status, 0, replaced.stderr)
  assert.equal(listings(replaced.calls).length, 1)
  assert.ok(!replaced.calls.some((call) => call.includes(' inspect ') || call.includes(' rm ')))
})

test('a Docker error listing a container stops the replacement after its retries, removing nothing', () => {
  const replaced = replaceContainers(['/var/tmp/guest/guest'], 'bench-claude-management', {
    listing: 'error',
  })
  assert.equal(replaced.status, 5, replaced.stderr)
  assert.match(replaced.stderr, /vm_guest_service_unknown: bench-claude-management/)
  assert.equal(listings(replaced.calls).length, 3)
  assert.ok(!replaced.calls.some((call) => call.includes(' rm ')))
})

/** Runs `credential-rollback.sh` with the given listing behaviour. */
function rollback(listing) {
  const mounts = ['/var/tmp/guest/guest', '/var/tmp/guest/claude-versions', RETIRE]
  return runBridge(
    'credential-rollback.sh',
    ['bench-agent-test', '/var/tmp/guest', 'bench-intake-runner:personal-test'],
    { mounts, listing },
  )
}

const converted = (calls) => calls.some((call) => call.includes('rollback-main.mjs'))

test('the rollback converts once both management containers are removed and confirmed gone', () => {
  const rolled = rollback('normal')
  assert.equal(rolled.status, 0, rolled.stderr)
  assert.ok(converted(rolled.calls))
  // Admission is closed and never reopened.
  assert.ok(rolled.calls.some((call) => call.includes('bench-turn close')))
  assert.ok(!rolled.calls.some((call) => call.includes('bench-turn open')))
})

test("the rollback refuses to convert while a management container can't be confirmed absent", () => {
  for (const [listing, error] of [
    ['error', /vm_guest_service_unknown: bench-claude-management/],
    ['error after removal', /vm_guest_service_not_removed: bench-claude-management/],
    ['kept', /vm_guest_service_not_removed: bench-claude-management/],
  ]) {
    const rolled = rollback(listing)
    assert.equal(rolled.status, 5, `${listing}: ${rolled.stderr}`)
    assert.match(rolled.stderr, error, listing)
    assert.ok(!converted(rolled.calls), `${listing} converted`)
    assert.ok(!rolled.calls.some((call) => call.includes('bench-turn open')), listing)
  }
})
