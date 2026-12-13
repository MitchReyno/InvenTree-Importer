const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const INSTALL = resolve(__dirname, '../deployment/keeper/install.sh')
const DIGEST = 'a'.repeat(64)
const MARKER_1 = '1'.repeat(64)
const MARKER_2 = '2'.repeat(64)

// Stand-ins for the VM's tools. The keeper service runs only while its installed code is there,
// and answers only while it runs; Docker lists the names in `containers`, fails to list while
// `ps-fails` exists, and never answers `info` while `info-hangs` exists. A launch call left by an
// old relay runs while `launch-call` exists; `pkill` ends it unless `launch-call-survives` exists.
// `timeout` gives every call one second and the clock moves 30 s each read, so deadlines pass
// quickly. Every call is logged.
const FAKES = {
  'rc-service': `#!/bin/sh
echo "rc-service $*" >> "$FAKE/calls.log"
# A service started here would keep any descriptor it inherits, the install lock's included.
[ -e /dev/fd/9 ] && echo "rc-service inherited the install lock" >> "$FAKE/calls.log"
case "$1 $2" in
  "docker restart") exit 0 ;;
  "bench-turn-keeper start"|"bench-turn-keeper restart")
    rm -f "$FAKE/running"
    [ -f "$BENCH_TURN_KEEPER_ROOT/opt/bench-turn-keeper/turn-keeper.mjs" ] || exit 1
    : > "$FAKE/running" ;;
  "bench-turn-keeper stop") rm -f "$FAKE/running" ;;
  "bench-turn-keeper status") [ -f "$FAKE/running" ] ;;
esac
`,
  'rc-update': '#!/bin/sh\nexit 0\n',
  timeout: `#!/bin/sh
shift
exec perl -e 'alarm 1; exec @ARGV or die' "$@"
`,
  date: `#!/bin/sh
n=$(cat "$FAKE/clock" 2>/dev/null || echo 0)
echo $((n + 30)) | tee "$FAKE/clock"
`,
  pkill: `#!/bin/sh
echo "pkill $*" >> "$FAKE/calls.log"
[ -f "$FAKE/launch-call-survives" ] || rm -f "$FAKE/launch-call"
exit 0
`,
  pgrep: '#!/bin/sh\n[ -f "$FAKE/launch-call" ]\n',
  // macOS has no flock(1); the lock itself is the VM's busybox applet.
  flock: '#!/bin/sh\necho "flock $*" >> "$FAKE/calls.log"\nexit 0\n',
  docker: `#!/bin/sh
echo "docker $*" >> "$FAKE/calls.log"
case "$1" in
  info) [ -f "$FAKE/info-hangs" ] && sleep 30; exit 0 ;;
  ps) [ -f "$FAKE/ps-fails" ] && exit 1; cat "$FAKE/containers" 2>/dev/null; exit 0 ;;
  rm) shift; [ "$1" = -f ] && shift
    for name in "$@"; do grep -vx "$name" "$FAKE/containers" > "$FAKE/c.tmp" || true; mv "$FAKE/c.tmp" "$FAKE/containers"; done ;;
esac
`,
  'bench-turn': `#!/bin/sh
echo "bench-turn $*" >> "$FAKE/calls.log"
[ -f "$FAKE/running" ] && [ -f "$BENCH_TURN_KEEPER_ROOT/opt/bench-turn-keeper/bench-turn.mjs" ] || exit 1
admission="$BENCH_TURN_KEEPER_ROOT/var/lib/bench-turn-keeper/admission.json"
if [ "$1" = close ] || [ "$1" = drain ]; then
  test "$BENCH_TURN_INSTALL_CLAIM" = "$(cat "$BENCH_TURN_KEEPER_ROOT/var/lib/bench-turn-keeper/install.claim")" || exit 1
fi
case "$1" in
  status) if grep -q '"open":true' "$admission" 2>/dev/null; then echo '{"ok":true,"open":true}'; else echo '{"ok":true,"open":false}'; fi ;;
  close) printf '{"open":false}' > "$admission" ;;
esac
exit 0
`,
}

async function vm(t) {
  const dir = await mkdtemp(join(tmpdir(), 'keeper-install-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'root')
  const fake = join(dir, 'fake')
  const bin = join(dir, 'bin')
  for (const path of [
    fake,
    bin,
    join(root, 'opt'),
    join(root, 'etc/init.d'),
    join(root, 'usr/local/bin'),
  ]) {
    await mkdir(path, { recursive: true })
  }
  for (const [name, body] of Object.entries(FAKES)) {
    await writeFile(join(bin, name), body)
    await chmod(join(bin, name), 0o755)
  }
  const v = { dir, root, fake }
  v.stage = async () => {
    const staged = join(root, 'opt/bench-turn-keeper.new')
    await mkdir(staged, { recursive: true })
    for (const name of ['bench-turn.mjs', 'turn-keeper.mjs', 'bench-turn-keeper.initd']) {
      await writeFile(join(staged, name), `${name}\n`)
    }
    return staged
  }
  v.install = async (marker, claim = marker) => {
    const state = join(root, 'var/lib/bench-turn-keeper')
    await mkdir(state, { recursive: true })
    await writeFile(join(state, 'install.claim'), claim)
    const staged = await v.stage()
    await rm(join(fake, 'calls.log'), { force: true })
    const result = spawnSync(
      'sh',
      [INSTALL, staged, '/guest', 'runner:test', DIGEST, marker, marker],
      {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          FAKE: fake,
          BENCH_TURN_KEEPER_ROOT: root,
        },
        encoding: 'utf8',
        timeout: 30_000,
      },
    )
    const calls = await readFile(join(fake, 'calls.log'), 'utf8').catch(() => '')
    return { code: result.status, stderr: result.stderr, calls }
  }
  v.marker = () =>
    readFile(join(root, 'opt/bench-turn-keeper/.installed'), 'utf8').then(
      (text) => text.trim(),
      () => null,
    )
  v.running = async () => (await stat(join(fake, 'running')).catch(() => null)) !== null
  return v
}

test('a first install fences through Docker, removes every turn container, and publishes its marker last', async (t) => {
  const v = await vm(t)
  await writeFile(
    join(v.fake, 'containers'),
    'bench-turn-x\nbench-claude-egress\nbench-tool-y-peer\n',
  )
  const { code, stderr, calls } = await v.install(MARKER_1)
  assert.equal(code, 0, stderr)
  assert.match(calls, /^flock 9\n/)
  assert.match(calls, /rc-service docker restart/)
  assert.equal(await readFile(join(v.fake, 'containers'), 'utf8'), 'bench-claude-egress\n')
  assert.equal(await v.marker(), MARKER_1)
  assert.ok(await v.running())
  const config = JSON.parse(
    await readFile(join(v.root, 'var/lib/bench-turn-keeper/config.json'), 'utf8'),
  )
  assert.deepEqual(config, { guest_dir: '/guest', image: 'runner:test', digest: DIGEST })
})

test('a rerun fences through the running keeper and leaves Docker alone', async (t) => {
  const v = await vm(t)
  assert.equal((await v.install(MARKER_1)).code, 0)
  const { code, calls } = await v.install(MARKER_2)
  assert.equal(code, 0)
  assert.doesNotMatch(calls, /docker restart/)
  assert.match(calls, /bench-turn close\nbench-turn drain 60000/)
  assert.equal(await v.marker(), MARKER_2)
})

test('a keeper that was open and no longer answers is reinstalled closed', async (t) => {
  const v = await vm(t)
  assert.equal((await v.install(MARKER_1)).code, 0)
  const admission = join(v.root, 'var/lib/bench-turn-keeper/admission.json')
  await writeFile(admission, '{"open":true}')
  await rm(join(v.root, 'opt/bench-turn-keeper'), { recursive: true })
  await rm(join(v.fake, 'running'))
  const { code, stderr } = await v.install(MARKER_2)
  assert.equal(code, 0, stderr)
  assert.equal(await readFile(admission, 'utf8'), '{"open":false}')
  assert.equal(await v.marker(), MARKER_2)
})

test('no service the installer starts inherits the install lock', async (t) => {
  const v = await vm(t)
  const first = await v.install(MARKER_1)
  assert.equal(first.code, 0, first.stderr)
  const second = await v.install(MARKER_2)
  assert.equal(second.code, 0, second.stderr)
  for (const { calls } of [first, second]) {
    assert.match(calls, /rc-service/)
    assert.doesNotMatch(calls, /inherited the install lock/)
  }
})

test('an upgrade interrupted between moving the old code aside and the new into place is repaired by a rerun', async (t) => {
  const v = await vm(t)
  assert.equal((await v.install(MARKER_1)).code, 0)
  // The state the interruption leaves: init script and client in place, the code aside, stopped.
  await rm(join(v.root, 'opt/bench-turn-keeper'), { recursive: true })
  await rm(join(v.fake, 'running'))
  const { code, stderr, calls } = await v.install(MARKER_2)
  assert.equal(code, 0, stderr)
  assert.match(stderr, /turn_keeper_unanswered_fencing_docker/)
  assert.match(calls, /rc-service docker restart/)
  assert.equal(await v.marker(), MARKER_2)
  assert.ok(await v.running())
})

test('a failed Docker listing fails the first install instead of reading as no containers', async (t) => {
  const v = await vm(t)
  await writeFile(join(v.fake, 'ps-fails'), '')
  const { code, stderr } = await v.install(MARKER_1)
  assert.notEqual(code, 0)
  assert.match(stderr, /docker_list_failed/)
  assert.equal(await v.marker(), null)
})

test("a relay's launch call left running is ended before Docker restarts, or the install stops", async (t) => {
  const v = await vm(t)
  await writeFile(join(v.fake, 'launch-call'), '')
  const { code, stderr, calls } = await v.install(MARKER_1)
  assert.equal(code, 0, stderr)
  const lines = calls.split('\n')
  const killed = lines.findIndex((line) => line.startsWith('pkill -9 -f docker (create|run)'))
  assert.ok(killed >= 0 && killed < lines.indexOf('rc-service docker restart'), calls)

  const stuck = await vm(t)
  await writeFile(join(stuck.fake, 'launch-call'), '')
  await writeFile(join(stuck.fake, 'launch-call-survives'), '')
  const refused = await stuck.install(MARKER_1)
  assert.notEqual(refused.code, 0)
  assert.match(refused.stderr, /turn_launches_remain/)
  assert.doesNotMatch(refused.calls, /docker restart/)
  assert.equal(await stuck.marker(), null)
})

test('a Docker that never answers ends the install unpublished, and the next install succeeds', async (t) => {
  const v = await vm(t)
  await writeFile(join(v.fake, 'info-hangs'), '')
  const began = Date.now()
  const hung = await v.install(MARKER_1)
  assert.notEqual(hung.code, 0)
  assert.match(hung.stderr, /docker_unavailable/)
  assert.ok(Date.now() - began < 20_000, 'the install gave up at its deadline')
  assert.equal(await v.marker(), null)
  await rm(join(v.fake, 'info-hangs'))
  const next = await v.install(MARKER_1)
  assert.equal(next.code, 0, next.stderr)
  assert.equal(await v.marker(), MARKER_1)
})

test('a stale installer reaching the lock after a successor leaves its keeper running', async (t) => {
  const v = await vm(t)
  assert.equal((await v.install(MARKER_2)).code, 0)
  const result = await v.install(MARKER_1, MARKER_2)
  assert.notEqual(result.code, 0)
  assert.match(result.stderr, /install_superseded/)
  assert.doesNotMatch(result.calls, /bench-turn close|rc-service/)
  assert.equal(await v.marker(), MARKER_2)
})
