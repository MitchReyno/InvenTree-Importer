// The Docker arguments for every container of a turn launch. Only the turn keeper uses them, so
// no launcher can create or remove a turn container itself.

/** The routes a launch may name: a provider's subscription or API key, or a synthetic turn. */
export const ROUTES = new Set(['claude', 'codex', 'claude-key', 'codex-key', 'none'])
/** How a launch runs: one bounded guest container, or the tool worker with its peer and egress. */
export const KINDS = new Set(['plain', 'tools'])
export const DELIVERIES = new Set(['inline', 'file'])
/** Run identities are the relay's random UUIDs; nothing else reaches a container name or path. */
export const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** A launch's private guest directory and runner image, as the relay checks its own arguments. */
export const GUEST_DIR = /^\/[a-zA-Z0-9_./-]+$/
export const IMAGE = /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$/

const NODE = ['node', '--no-experimental-strip-types', '--enable-source-maps']
const GUEST_ENTRY = [...NODE, 'dist/guest/guest-main.mjs']
const WORKER_ENTRY = [...NODE, 'dist/guest/tool-worker.mjs']
const EGRESS_ENTRY = ['python3', '/opt/guest-tools/guest-egress.py']

/** Every container name a launch can create, so removal never depends on how far a create got. */
export function containerNames(runId, kind, route) {
  if (kind === 'tools') {
    const name = 'bench-tool-' + runId
    return { worker: name, peer: name + '-peer', egress: name + '-egress' }
  }
  const turn = 'bench-turn-' + runId
  return route?.endsWith('-key') ? { turn, egress: turn + '-egress' } : { turn }
}

export function plainKeyPolicy(route) {
  return { version: 2, route, public_pages: false, protected_hosts: [] }
}

function providerFlag(route) {
  if (route.endsWith('-key')) return 'INTAKE_VM_API_KEY_PROVIDER=' + route.slice(0, -4)
  return route === 'codex' ? 'INTAKE_VM_CODEX_SUBSCRIPTION=1' : 'INTAKE_VM_CLAUDE_SUBSCRIPTION=1'
}

/** A credential version's ID, as the guest's versions store makes it. */
export const VERSION_ID = /^[0-9a-f]{32}$/

/**
 * What a lane's start line asks the keeper to mount (design decision 6): the route's default,
 * one named version, or nothing for a probe. The `none` route has no credential to name.
 */
export function laneSelector(route, value) {
  if (value === 'default' || value === 'probe') {
    return true
  }
  return route !== 'none' && typeof value === 'string' && VERSION_ID.test(value)
}

/** Where a probe's guest reads the keeper's removal records, by run, read-only. */
export const REMOVAL_RECORDS_MOUNT = '/run/keeper-runs'

/**
 * What the guest greets with (`guest-main.ts`): its run, its start line's selector, the version
 * the keeper mounted (`none` for none) and whether the selector's version couldn't be mounted.
 */
function laneEnvironment(flag, { runId, selector, versionId, credentialMissing }) {
  return [
    flag,
    `INTAKE_VM_RUN_ID=${runId}`,
    flag,
    `INTAKE_VM_LANE_SELECTOR=${selector}`,
    flag,
    `INTAKE_VM_CREDENTIAL_VERSION=${versionId ?? 'none'}`,
    flag,
    `INTAKE_VM_CREDENTIAL_MISSING=${credentialMissing ? 1 : 0}`,
  ]
}

/** A probe's guest alone reads the removal records; no other container sees them. */
function removalRecordMounts(selector, removalRecords) {
  if (selector !== 'probe') {
    return []
  }
  if (!removalRecords) {
    throw new Error('removal_records_required')
  }
  return ['--mount', `type=bind,src=${removalRecords},dst=${REMOVAL_RECORDS_MOUNT},readonly`]
}

// CLIs can retain output anywhere in their working tree. Key routes must
// never share that mount with a peer, another provider or a subscription.
// Keep it stable across rotations so the same route can resume and probe.
export function sessionDirectory(guestDir, route, role) {
  if (route.endsWith('-key')) return `${guestDir}/${route}-${role}-sessions`
  return role === 'worker' ? `${guestDir}/tool-sessions` : `${guestDir}/sessions`
}

/** The paths a Codex turn's thread store covers inside its `CODEX_HOME` (design decision 7). */
export const CODEX_THREAD_PATHS = ['sessions', 'archived_sessions', 'thread-writer-locks']

export function versionKind(route) {
  if (route.endsWith('-key')) return route.slice(0, -4) + '-versions/key'
  return route === 'codex' ? 'codex-versions/signin' : 'claude-versions/token'
}

/** The only credential directory visible to this turn. */
export function versionPath(guestDir, route, versionId) {
  const kind = versionKind(route)
  return `${guestDir}/${kind}/${versionId}`
}

/** A route's durable thread store, which no version contains. */
export function codexThreadStore(guestDir) {
  return `${guestDir}/codex-threads/subscription`
}

/**
 * The one version a turn mounts, and nothing else of its route's credentials: Claude's token
 * read-only; a Codex sign-in home read-write at the fixed `CODEX_HOME`, since Codex refreshes its
 * tokens there, with the thread store bound over its thread paths. No version mounts nothing.
 */
export function versionMounts(guestDir, route, versionId) {
  if (!versionId || route === 'none') {
    return []
  }
  const version = versionPath(guestDir, route, versionId)
  if (route.endsWith('-key')) {
    const mounts = ['--mount', 'type=bind,src=' + version + ',dst=/run/api-key,readonly']
    if (route === 'codex-key')
      mounts.push(
        '--mount',
        'type=bind,src=' + guestDir + '/codex-threads/api_key,dst=/run/codex-api',
      )
    return mounts
  }
  if (route === 'claude') {
    return ['--mount', `type=bind,src=${version},dst=/run/claude-token,readonly`]
  }
  const threads = codexThreadStore(guestDir)
  return [
    '--mount',
    `type=bind,src=${version},dst=/run/codex-state/account`,
    '--mount',
    `type=bind,src=${threads},dst=/run/codex-threads`,
    ...CODEX_THREAD_PATHS.flatMap((path) => [
      '--mount',
      `type=bind,src=${threads}/${path},dst=/run/codex-state/account/${path}`,
    ]),
  ]
}

function egressSpec(names, dirs, flag, image) {
  const egress = [
    'run',
    '-d',
    '--name',
    names.egress,
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=24',
    '--memory=64m',
    '--env',
    flag,
    '--volume',
    `${dirs.egress}:/run/egress`,
    '--volume',
    `${dirs.policy}:/run/policy:ro`,
    image,
    ...EGRESS_ENTRY,
  ]
  return { role: 'egress', name: names.egress, args: egress }
}

/** The plain launch: one container the launcher attaches to, created but not started. */
export function plainTurn({
  turnDir,
  runId,
  route,
  guestDir,
  image,
  versionId = null,
  selector = 'default',
  credentialMissing = false,
  removalRecords,
}) {
  const names = containerNames(runId, 'plain', route)
  const { turn } = names
  const lane = { runId, selector, versionId, credentialMissing }
  const dirs = names.egress ? toolTurnDirectories(turnDir) : undefined
  const socket = dirs?.egress ?? guestDir + (route === 'codex' ? '/codex-egress' : '/egress')
  const providerMounts =
    route === 'none'
      ? []
      : [
          '-e',
          providerFlag(route),
          ...versionMounts(guestDir, route, versionId),
          '--mount',
          'type=bind,src=' + socket + ',dst=/run/egress,readonly',

          ...(route.startsWith('claude')
            ? [
                '--tmpfs=/home/node/.claude:rw,nosuid,nodev,uid=1000,gid=1000,mode=700,size=32m',
                '--tmpfs=/home/node/.config:rw,nosuid,nodev,uid=1000,gid=1000,mode=700,size=4m',
              ]
            : []),
        ]
  return {
    ...(dirs ? { egress: egressSpec(names, dirs, providerFlag(route), image) } : {}),
    attach: turn,
    role: 'supervisor',
    name: turn,
    create: [
      'create',
      '-i',
      '--name',
      turn,
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--pids-limit=64',
      '--memory=384m',
      '--tmpfs=/tmp:rw,nosuid,nodev,size=32m',
      '--mount',
      `type=bind,src=${guestDir}/guest,dst=/run/bench-pair,readonly`,
      '--mount',
      `type=bind,src=${sessionDirectory(guestDir, route, 'plain')},dst=/home/node/sessions`,
      ...laneEnvironment('-e', lane),
      ...removalRecordMounts(selector, removalRecords),
      ...providerMounts,
      image,
      ...GUEST_ENTRY,
    ],
  }
}

/** The directories a tool launch binds, under its own working directory `turnDir`. */
export function toolTurnDirectories(turnDir) {
  return {
    rpc: `${turnDir}/rpc`,
    reap: `${turnDir}/reap`,
    egress: `${turnDir}/egress`,
    policy: `${turnDir}/policy`,
  }
}

const ISOLATED = [
  '--network=none',
  '--read-only',
  '--cap-drop=ALL',
  '--security-opt=no-new-privileges',
  '--pids-limit=128',
]

/** The image label that says the guest and its tool worker speak the raw output handshake. */
export const HANDSHAKE_LABEL = 'io.bench-intake.raw-output-handshake'

/**
 * The tool launch: the egress sidecar and the worker, started detached in that order, then the
 * paired peer the launcher attaches to. `image` is the inspected image ID, so a tag moved during
 * the turn changes no container; `handshake` is that image's label. `seccomp` is the browser
 * profile's path when it exists.
 */
export function toolTurn({
  runId,
  route,
  guestDir,
  image,
  handshake = false,
  delivery,
  turnDir,
  seccomp,
  versionId = null,
  selector = 'default',
  credentialMissing = false,
  removalRecords,
}) {
  const names = containerNames(runId, 'tools')
  const lane = { runId, selector, versionId, credentialMissing }
  const dirs = toolTurnDirectories(turnDir)
  const flag = providerFlag(route)
  const credentialMounts = route.startsWith('claude')
    ? [
        ...versionMounts(guestDir, route, versionId),
        '--volume',
        `${dirs.egress}:/run/egress:ro`,
        '--tmpfs',
        '/home/node/.claude:uid=1000,gid=1000,mode=700,size=32m',
        '--tmpfs',
        '/home/node/.config:uid=1000,gid=1000,mode=700,size=4m',
      ]
    : [...versionMounts(guestDir, route, versionId), '--volume', `${dirs.egress}:/run/egress:ro`]
  const worker = [
    'run',
    ...ISOLATED,
    '-d',
    '--name',
    names.worker,
    '--memory=640m',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,size=64m',
    '--env',
    flag,
    '--env',
    `INTAKE_VM_EVIDENCE_DELIVERY=${delivery}`,
    ...laneEnvironment('--env', lane),
    '--env',
    `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=${handshake ? 1 : 0}`,
    ...(seccomp ? ['--security-opt', `seccomp=${seccomp}`] : []),
    ...credentialMounts,
    '--volume',
    `${dirs.rpc}:/run/turn`,
    '--volume',
    `${sessionDirectory(guestDir, route, 'worker')}:/home/node/sessions`,
    image,
    ...WORKER_ENTRY,
  ]
  const peer = [
    'create',
    ...ISOLATED,
    '-i',
    '--name',
    names.peer,
    '--memory=256m',
    '--tmpfs',
    '/tmp:size=16m',
    '--env',
    flag,
    '--env',
    'INTAKE_VM_TOOL_WORKER=1',
    '--env',
    'INTAKE_VM_REAP_PROOF=1',
    '--env',
    `INTAKE_VM_RAW_OUTPUT_HANDSHAKE=${handshake ? 1 : 0}`,
    ...laneEnvironment('--env', lane),
    ...removalRecordMounts(selector, removalRecords),
    '--volume',
    `${dirs.reap}:/run/reap`,
    '--volume',
    `${dirs.policy}:/run/policy`,
    '--volume',
    `${dirs.rpc}:/run/turn:ro`,
    '--volume',
    `${guestDir}/guest:/run/bench-pair:ro`,
    '--volume',
    `${sessionDirectory(guestDir, route, 'peer')}:/home/node/sessions`,
    image,
    ...GUEST_ENTRY,
  ]
  return {
    attach: names.peer,
    egress: egressSpec(names, dirs, flag, image),
    worker: { role: 'worker', name: names.worker, args: worker },
    peer: { role: 'supervisor', name: names.peer, args: peer },
    workerSocket: `${dirs.rpc}/worker.sock`,
  }
}
