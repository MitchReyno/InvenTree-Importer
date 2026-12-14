// The turn keeper: the only caller that creates or removes turn containers on the VM. Each run is
// journaled before Docker is asked for anything, and a run leaves the journal only once Docker
// reports every container of it gone and its removal record is written.
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { chown, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  DELIVERIES,
  GUEST_DIR,
  IMAGE,
  KINDS,
  HANDSHAKE_LABEL,
  ROUTES,
  RUN_ID,
  VERSION_ID,
  CODEX_THREAD_PATHS,
  codexThreadStore,
  containerNames,
  laneSelector,
  plainTurn,
  sessionDirectory,
  toolTurn,
  toolTurnDirectories,
  versionKind,
  versionPath,
} from './container-specs.mjs'

// A key directory can survive loss of its material. Check metadata before
// journaling the selected version, without reading the credential into the keeper.
function availableVersion(guestDir, route, id) {
  const path = versionPath(guestDir, route, id)
  if (!route.endsWith('-key')) return existsSync(path)
  try {
    const secret = lstatSync(join(path, 'secret'))
    return secret.isFile() && secret.size > 0
  } catch {
    return false
  }
}

/** Bounds on single Docker calls; a create pulls nothing, the runner image is already loaded. */
const REMOVE_TIMEOUT_MS = 30_000
const LIST_TIMEOUT_MS = 15_000
const RESTART_TIMEOUT_MS = 120_000
/** How long the tool worker gets to open its socket, as `tool-turn.sh` waited. */
const WORKER_SOCKET_WAIT_MS = 15_000
const WORKER_SOCKET_POLL_MS = 100
/** Failed removals and restarts are retried for as long as the keeper runs, backing off to this. */
const RETRY_MAX_MS = 10_000
/** After a drain stops the runs left, how long their removal may take before drain reports them. */
// A removal that hasn't confirmed its containers gone by then gets a Docker restart, whatever held it.
export const REMOVAL_DEADLINE_MS = 60_000
/**
 * How long a drain waits for the runs it stopped: a removal's deadline, the attempt that finds it
 * overdue, the restart with its call sweep, and a last attempt, with their retry waits.
 */
// TODO(#583): doesn't count a start still creating its containers when the drain stops it.
export const DRAIN_REMOVAL_MS =
  REMOVAL_DEADLINE_MS +
  2 * (REMOVE_TIMEOUT_MS + LIST_TIMEOUT_MS + RETRY_MAX_MS) +
  LIST_TIMEOUT_MS +
  RESTART_TIMEOUT_MS +
  30_000
/** The uid and gid the turn images run as, which own the directories a tool launch binds. */
const GUEST_USER = 1000
const DIGEST = /^[0-9a-f]{64}$/
const SESSION_RELATIVE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}-[1-9][0-9]{0,18}$/

export class KeeperError extends Error {
  /** `detail` joins the error answer. */
  constructor(code, detail = {}) {
    super(code)
    this.code = code
    this.detail = detail
  }
}

/** Every container name a journal entry may have, all of both kinds when its kind is unknown. */
function entryContainers(entry) {
  const kinds = KINDS.has(entry.kind) ? [entry.kind] : [...KINDS]
  return kinds.flatMap((kind) =>
    Object.values(containerNames(entry.run_id, kind, entry.route ?? 'codex-key')),
  )
}

function checkVersionId(versionId) {
  if (typeof versionId !== 'string' || !VERSION_ID.test(versionId)) {
    throw new KeeperError('invalid_request')
  }
}

function checkStartRequest(request) {
  const valid =
    typeof request.run_id === 'string' &&
    RUN_ID.test(request.run_id) &&
    ROUTES.has(request.route) &&
    KINDS.has(request.kind) &&
    DELIVERIES.has(request.delivery) &&
    typeof request.guest_dir === 'string' &&
    GUEST_DIR.test(request.guest_dir) &&
    !request.guest_dir.split('/').includes('..') &&
    typeof request.image === 'string' &&
    IMAGE.test(request.image) &&
    !(request.kind === 'tools' && request.route === 'none') &&
    laneSelector(request.route, request.selector)
  if (!valid) {
    throw new KeeperError('invalid_request')
  }
}

/** A file's text, or null when it doesn't exist; any other failure rejects. */
async function readIfPresent(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function syncDirectory(path) {
  const handle = await open(path, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function exists(path) {
  return (await stat(path).catch(() => null)) !== null
}

/** Makes a directory the guest user owns, as `install -d -m 0700 -o 1000 -g 1000` did. */
async function guestDirectory(path, owned) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (owned) {
    await chown(path, GUEST_USER, GUEST_USER)
  }
}

export class TurnKeeper {
  /**
   * `docker(args, { timeoutMs })` and `restartDocker({ timeoutMs })` resolve `{ code, stdout }`.
   * `endOrphanCalls({ timeoutMs })` ends every create or run call still running, this keeper's or
   * a crashed one's, before Docker restarts.
   * `ownsGuestFiles` is false only in tests that can't change file ownership.
   */
  constructor({
    journal,
    docker,
    restartDocker,
    endOrphanCalls = async () => ({ code: 0 }),
    turnsDir,
    log,
    ownsGuestFiles = true,
    createTimeoutMs = 60_000,
    now = Date.now,
  }) {
    this.now = now
    // Counts the Docker restarts begun, so a result from before one is never acted on after it.
    this.restartGeneration = 0
    this.createTimeoutMs = createTimeoutMs
    this.journal = journal
    this.docker = docker
    this.restartDocker = restartDocker
    this.endOrphanCalls = endOrphanCalls
    this.turnsDir = turnsDir
    this.log = log ?? (() => {})
    this.ownsGuestFiles = ownsGuestFiles
    this.runs = new Map()
    // Woken by `runsChanged` whenever a run is added or removed.
    this.runWaiters = new Set()
    this.admission = { open: false }
    this.config = undefined
    // Set while Docker restarts for an uncertain create; starts are refused meanwhile.
    this.dockerRecovery = undefined
    // The restart that fenced each run, until it is removed: its lost creates need no other.
    this.fencedBy = new Map()
    // Versions a credential delete has retired: never mounted until released (design decision 7).
    this.retired = new Set()
  }

  /**
   * Runs before the keeper answers anything. With any run journaled, it can't tell whether Docker
   * will still finish a create or a remove, so it restarts Docker, which ends every container,
   * then confirms each run's containers gone, writes receipts and records, and clears the entries.
   */
  async recover() {
    await this.journal.prepare()
    await mkdir(this.turnsDir, { recursive: true, mode: 0o700 })
    this.retired = new Set(await this.journal.retirements())
    this.admission = await this.journal.admission()
    this.config = await this.journal.config()
    let entries = []
    await this.untilSucceeded('journal_read', async () => {
      try {
        entries = await this.journal.entries()
        return { code: 0 }
      } catch (error) {
        return { code: null, stderr: error.message }
      }
    })
    if (entries.length > 0) {
      this.log({ event: 'recovery_docker_restart', runs: entries.map((entry) => entry.run_id) })
      // A call the old keeper started may not have reached Docker yet; it must not after the restart.
      await this.untilSucceeded('orphan_docker_calls', () =>
        this.endOrphanCalls({ timeoutMs: LIST_TIMEOUT_MS }),
      )
      await this.untilSucceeded('docker_restart', () =>
        this.restartDocker({ timeoutMs: RESTART_TIMEOUT_MS }),
      )
      for (const entry of entries) {
        await this.finishRemoval(entry, { dockerRestarted: true })
      }
    }
    await this.journal.pruneRecords()
  }

  async untilSucceeded(event, action) {
    for (let waitMs = 500; ; waitMs = Math.min(waitMs * 2, RETRY_MAX_MS)) {
      const result = await action()
      if (result.code === 0) {
        return result
      }
      this.log({ event: `${event}_retry`, code: result.code, stderr: result.stderr?.slice(0, 500) })
      await delay(waitMs)
    }
  }

  /**
   * Admits a run, journals it, then creates its containers; resolves the container the launcher
   * attaches to. The admission check and the in-memory registration happen in one step, so a run
   * is either refused or counted by any drain that follows.
   */
  async start(request, owner, progress = () => {}) {
    checkStartRequest(request)
    if (!this.admission.open) {
      throw new KeeperError('closed')
    }
    if (this.dockerRecovery) {
      throw new KeeperError('docker_recovering')
    }
    if (this.runs.has(request.run_id)) {
      throw new KeeperError('duplicate_run')
    }
    const entry = {
      run_id: request.run_id,
      route: request.route,
      kind: request.kind,
      delivery: request.delivery,
      // The relay's own installation: the managed one, or a qualification run's.
      guest_dir: request.guest_dir,
      image: request.image,
      // Resolved here, in the same step as the run's registration, so `retire` sees every run
      // that will mount a version, and a later change of default never changes this run's.
      ...this.resolveSelector(request),
      phase: 'creating',
      ...(request.kind === 'tools' || request.route.endsWith('-key')
        ? { turn_dir: join(this.turnsDir, request.run_id) }
        : {}),
    }
    const run = { entry, owner, removal: undefined, progress }
    this.runs.set(entry.run_id, run)
    this.runsChanged()
    run.created = this.create(run)
    // A launcher that died before its start was read never sees an answer: stop the run now.
    if (owner?.gone) {
      this.ownerGone(owner)
    }
    let attach
    try {
      attach = await run.created
    } catch (error) {
      this.log({ event: 'start_failed', run_id: entry.run_id, error: error.message })
      // Answered now: an uncertain create's removal waits for a Docker restart.
      this.stopInBackground(entry.run_id)
      throw new KeeperError('start_failed')
    }
    // Its owner may have gone, `stop` arrived, or Docker restarted while it was being created.
    if (run.removal || run.fenced) {
      throw new KeeperError('stopped')
    }
    return { attach }
  }

  /**
   * What a run's start line mounts (design decision 6): `default` the route's guest default, a
   * named version itself, `probe` nothing. A version that is retired or missing, or a default of
   * none, mounts nothing and is `credential_missing`: the guest greets so and its turn waits for
   * login. The `none` route has no credential, so it mounts nothing and misses nothing.
   */
  resolveSelector({ route, selector, guest_dir: guestDir }) {
    if (selector === 'probe' || route === 'none') {
      return { selector, version_id: null, credential_missing: false }
    }
    const wanted = selector === 'default' ? this.guestDefault(route, guestDir) : selector
    const usable =
      typeof wanted === 'string' &&
      VERSION_ID.test(wanted) &&
      !this.retired.has(wanted) &&
      availableVersion(guestDir, route, wanted)
    return { selector, version_id: usable ? wanted : null, credential_missing: !usable }
  }

  /** The route's default as its versions store names it; null when it names none or can't be read. */
  guestDefault(route, guestDir) {
    const kind = versionKind(route)
    try {
      return JSON.parse(readFileSync(join(guestDir, kind, 'store.json'), 'utf8')).default ?? null
    } catch {
      return null
    }
  }

  /** Refuses a version a run's journal names; otherwise journals its retirement. */
  async retire(versionId) {
    checkVersionId(versionId)
    for (const run of this.runs.values()) {
      if (run.entry.version_id === versionId) {
        throw new KeeperError('in_use')
      }
    }
    // Before the write, so a start between here and the write can't resolve to it.
    this.retired.add(versionId)
    await this.journal.retire(versionId)
    return { retired: true }
  }

  async release(versionId) {
    checkVersionId(versionId)
    await this.journal.release(versionId)
    this.retired.delete(versionId)
    return { released: true }
  }

  /**
   * A Codex sign-in version's home gets the thread store's mount points, and the store its
   * directories, owned by the guest user, since the turn container is read-only.
   */
  async prepareCodexMounts(entry) {
    if (entry.route === 'codex-key' && entry.version_id) {
      await guestDirectory(join(entry.guest_dir, 'codex-threads/api_key'), this.ownsGuestFiles)
      return
    }
    if (entry.route !== 'codex' || !entry.version_id) {
      return
    }
    const owned = this.ownsGuestFiles
    const threads = codexThreadStore(entry.guest_dir)
    const home = versionPath(entry.guest_dir, 'codex', entry.version_id)
    for (const path of [...CODEX_THREAD_PATHS, 'sqlite']) {
      await guestDirectory(join(threads, path), owned)
    }
    for (const path of CODEX_THREAD_PATHS) {
      await guestDirectory(join(home, path), owned)
    }
  }

  async create(run) {
    const { entry } = run
    if (await this.journal.removed(entry.run_id)) {
      throw new Error('run_already_removed')
    }
    await this.journal.write(entry)
    await this.prepareCodexMounts(entry)
    if (entry.route.endsWith('-key')) {
      const role = entry.kind === 'tools' ? 'peer' : 'plain'
      await guestDirectory(
        sessionDirectory(entry.guest_dir, entry.route, role),
        this.ownsGuestFiles,
      )
    }
    const attach =
      entry.kind === 'tools' ? await this.createToolTurn(run) : await this.createPlainTurn(run)
    entry.phase = 'running'
    await this.journal.write(entry)
    return attach
  }

  /** What the run's guest containers are told and mount for its lane. */
  laneOf(entry) {
    return {
      versionId: entry.version_id ?? null,
      selector: entry.selector,
      credentialMissing: entry.credential_missing === true,
      removalRecords: this.journal.recordsDir,
    }
  }

  async createPlainTurn(run) {
    const { entry } = run
    if (entry.turn_dir) await this.prepareTurnDirectory(entry)
    const image = entry.turn_dir ? (await this.inspectImage(entry.image)).id : entry.image
    const spec = plainTurn({
      turnDir: entry.turn_dir,
      runId: entry.run_id,
      route: entry.route,
      guestDir: entry.guest_dir,
      image,
      ...this.laneOf(entry),
    })
    if (spec.egress && entry.version_id) {
      // Plain guests run the provider themselves. Keep the policy outside that container
      // so the provider cannot enable public pages by editing it.
      const policy = { version: 2, route: entry.route, public_pages: false, protected_hosts: [] }
      const policyPath = join(entry.turn_dir, 'policy', 'policy.json')
      await writeFile(policyPath, JSON.stringify(policy), { mode: 0o444, flag: 'wx' })
      if (this.ownsGuestFiles) await chown(policyPath, GUEST_USER, GUEST_USER)
      await this.launch(run, { ...spec.egress, image })
      await this.waitForKeyEgress(entry)
    }
    await this.launch(run, { image, role: spec.role, name: spec.name, args: spec.create })
    return spec.attach
  }

  async prepareTurnDirectory(entry) {
    const owned = this.ownsGuestFiles
    await mkdir(entry.turn_dir, { mode: 0o700 })
    for (const path of Object.values(toolTurnDirectories(entry.turn_dir))) {
      await guestDirectory(path, owned)
    }
    // On disk before the peer can write its reap claim into them.
    await syncDirectory(entry.turn_dir)
    await syncDirectory(this.turnsDir)
  }

  async createToolTurn(run) {
    const { entry } = run
    await this.prepareTurnDirectory(entry)
    await guestDirectory(
      sessionDirectory(entry.guest_dir, entry.route, 'worker'),
      this.ownsGuestFiles,
    )
    const seccompPath = join(entry.guest_dir, 'browser-seccomp.json')
    const { id, handshake } = await this.inspectImage(entry.image)
    const spec = toolTurn({
      runId: entry.run_id,
      route: entry.route,
      guestDir: entry.guest_dir,
      image: id,
      handshake,
      delivery: entry.delivery,
      turnDir: entry.turn_dir,
      seccomp: (await exists(seccompPath)) ? seccompPath : undefined,
      ...this.laneOf(entry),
    })
    // A key probe or missing-key greeting only reads local state. It must
    // still be able to settle a run when the provider sidecar is unavailable.
    const keyTurn = entry.route.endsWith('-key')
    if (!keyTurn || entry.version_id) {
      await this.launch(run, { ...spec.egress, image: id })
    }
    await this.launch(run, { ...spec.worker, image: id })
    // The worker binds its local proxy without connecting to the upstream sidecar.
    // Do not admit a provider request through the peer until both sockets exist.
    await Promise.all([
      this.waitForSocket(spec.workerSocket),
      keyTurn && entry.version_id ? this.waitForKeyEgress(entry) : undefined,
    ])
    await this.launch(run, { ...spec.peer, image: id })
    return spec.attach
  }

  /**
   * Records one container's launch, in the keeper's log and to the launcher, then creates it. A call that ends
   * without Docker's answer may still finish in the daemon, so the entry is marked `uncertain` and
   * its removal restarts Docker before trusting an empty list.
   */
  async launch(run, { role, name, args, image = run.entry.image }) {
    if (run.fenced) {
      throw new Error('docker_restarted')
    }
    const record = { role, name, image, args }
    this.log({ event: 'guest_launch', run_id: run.entry.run_id, ...record })
    run.progress({ launch: record })
    const result = await this.docker(args, { timeoutMs: this.createTimeoutMs })
    // TODO(#577): a nonzero exit after the request reached Docker is taken as a definite rejection.
    if (result.code === null) {
      run.entry.uncertain = true
      await this.noteInJournal(run.entry)
    }
    if (result.code !== 0) {
      throw new Error(`docker_${args[0]}_failed`)
    }
  }

  /**
   * One inspection names the image every tool container runs and whether it speaks the raw output
   * handshake; a missing or other label means it doesn't.
   */
  async inspectImage(image) {
    const result = await this.docker(
      [
        'image',
        'inspect',
        '--format',
        `{{.Id}} {{json (index .Config.Labels "${HANDSHAKE_LABEL}")}}`,
        image,
      ],
      { timeoutMs: LIST_TIMEOUT_MS },
    )
    const output = result.stdout.trim()
    const id = output.split(' ', 1)[0]
    let label
    try {
      // The whole label, quoted by Docker, so `1 preview` or `1 ` is not `1`; null when absent.
      label = JSON.parse(output.slice(id.length + 1))
    } catch {
      label = undefined
    }
    if (result.code !== 0 || !/^sha256:[0-9a-f]+$/.test(id) || label === undefined) {
      throw new Error('image_inspect_failed')
    }
    return { id, handshake: label === '1' }
  }

  waitForKeyEgress(entry) {
    return this.waitForSocket(join(entry.turn_dir, 'egress', entry.route.slice(0, -4) + '.sock'))
  }

  async waitForSocket(path) {
    const deadline = Date.now() + WORKER_SOCKET_WAIT_MS
    while (Date.now() < deadline) {
      const info = await stat(path).catch(() => null)
      if (info?.isSocket()) {
        return
      }
      await delay(WORKER_SOCKET_POLL_MS)
    }
    throw new Error('worker_socket_missing')
  }

  /** Recheck a boot sweep against Docker. A replacement or a running turn must survive. */
  async sweep(ids, procStat = '/proc/stat') {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 50 ||
      !ids.every((id) => typeof id === 'string' && /^[0-9a-f]{64}$/.test(id))
    ) {
      throw new KeeperError('invalid_request')
    }
    const generation = this.restartGeneration
    if (this.dockerRecovery) {
      throw new KeeperError('docker_recovering')
    }
    const listing = await this.docker(
      [
        'inspect',
        '--type',
        'container',
        '--format',
        '{{.Id}} {{.Name}} {{.State.Status}} {{.Created}}',
        ...ids,
      ],
      { timeoutMs: LIST_TIMEOUT_MS },
    )
    if (listing.code !== 0 || listing.truncated) {
      throw new KeeperError('sweep_inspect_failed')
    }
    // Use the same kernel timestamp as createdBeforeBoot in vm-provision.cjs.
    // Rounding uptime can put the cutoff on the wrong side of a stopped turn.
    const stats = await readIfPresent(procStat)
    const bootSeconds = Number(/^btime (\d+)$/m.exec(stats ?? '')?.[1])
    if (!Number.isFinite(bootSeconds)) {
      return { removed: 0 }
    }
    const boot = bootSeconds * 1000
    const eligible = []
    for (const line of listing.stdout.trim().split('\n')) {
      const [id, name, state, created] = line.split(' ')
      const run = /^\/bench-(?:tool|turn)-([0-9a-f-]+)(?:-peer|-egress)?$/.exec(name)?.[1]
      if (
        ids.includes(id) &&
        RUN_ID.test(run) &&
        !this.runs.has(run) &&
        ['exited', 'created', 'dead'].includes(state) &&
        Date.parse(created) < boot
      ) {
        eligible.push(id)
      }
    }
    if (generation !== this.restartGeneration || this.dockerRecovery) {
      throw new KeeperError('docker_recovering')
    }
    if (eligible.length) {
      const removed = await this.docker(['rm', ...eligible], { timeoutMs: REMOVE_TIMEOUT_MS })
      if (removed.code !== 0) {
        throw new KeeperError('sweep_remove_failed')
      }
    }
    return { removed: eligible.length }
  }

  /**
   * Removes a run's containers and settles it. Idempotent: a run already settled answers removed
   * from its record, and a second stop waits for the first.
   */
  async stop(runId) {
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) {
      throw new KeeperError('invalid_request')
    }
    const run = this.runs.get(runId)
    if (!run) {
      return { removed: await this.journal.removed(runId) }
    }
    run.removal ??= this.removeRun(run)
    await run.removal
    return { removed: true }
  }

  /** A launcher's connection closed: a run it started and didn't stop is stopped now. */
  ownerGone(owner) {
    owner.gone = true
    for (const [runId, run] of this.runs) {
      if (run.owner !== owner || run.removal) {
        continue
      }
      this.log({ event: 'owner_gone', run_id: runId })
      this.stopInBackground(runId)
    }
  }

  stopInBackground(runId) {
    this.stop(runId).catch((error) => {
      this.log({ event: 'stop_failed', run_id: runId, error: error.message })
    })
  }

  async removeRun(run) {
    // A create in flight could still make a container after an earlier remove, so it finishes
    // first; every Docker call it makes is bounded.
    await run.created.catch(() => undefined)
    await this.finishRemoval(run.entry)
    this.runs.delete(run.entry.run_id)
    this.fencedBy.delete(run.entry.run_id)
    this.runsChanged()
  }

  /** The one place a change to the runs is announced, so no waiter misses one. */
  runsChanged() {
    for (const waiter of [...this.runWaiters]) {
      waiter()
    }
  }

  /** Resolves once `check()` holds, rechecking after each change to the runs. */
  async untilRuns(check) {
    while (!check()) {
      await new Promise((resolve) => {
        const waiter = () => {
          this.runWaiters.delete(waiter)
          resolve()
        }
        this.runWaiters.add(waiter)
      })
    }
  }

  /**
   * Restarts Docker for an uncertain create, so it can't still register a container, or for a
   * removal past its deadline, so a hung or stalled teardown can finish.
   * The restart ends running turns. The coordinator checks the journal and removal
   * record to settle each affected turn. Starts are refused during recovery.
   * Overlapping uncertain creates share one restart.
   */
  recoverDocker(runId, reason = 'uncertain_create') {
    this.log({ event: `${reason}_docker_restart`, run_id: runId })
    if (this.dockerRecovery) {
      return this.dockerRecovery
    }
    // Every run admitted so far makes no further Docker call and gets no start answer, and is
    // removed after the restart, so even a container created and attached late is ended.
    const fenced = [...this.runs.values()]
    for (const run of fenced) {
      run.fenced = true
    }
    this.restartGeneration += 1
    this.dockerRecovery = (async () => {
      // A call already running would otherwise reach the restarted engine.
      await this.untilSucceeded('orphan_docker_calls', () =>
        this.endOrphanCalls({ timeoutMs: LIST_TIMEOUT_MS }),
      )
      await this.untilSucceeded('docker_restart', () =>
        this.restartDocker({ timeoutMs: RESTART_TIMEOUT_MS }),
      )
      for (const run of fenced) {
        this.stopInBackground(run.entry.run_id)
      }
    })().finally(() => {
      this.dockerRecovery = undefined
    })
    for (const run of fenced) {
      this.fencedBy.set(run.entry.run_id, this.dockerRecovery)
    }
    return this.dockerRecovery
  }

  async finishRemoval(entry, { dockerRestarted = false } = {}) {
    entry.phase = 'removing'
    await this.noteInJournal(entry)
    if (entry.uncertain && !dockerRestarted) {
      // Every call of a fenced run ended before its restart, which covers any create it lost even
      // if the loss was only seen after that restart finished.
      await (this.fencedBy.get(entry.run_id) ?? this.recoverDocker(entry.run_id))
    }
    await this.removeContainers(entry)
    if (entry.kind === 'tools' && entry.turn_dir) {
      await this.untilSucceeded('reap_receipt', () => this.reapReceiptAttempt(entry))
    }
    if (entry.turn_dir) {
      await this.untilSucceeded('turn_dir_removal', async () => {
        try {
          await rm(entry.turn_dir, { recursive: true, force: true })
          return { code: 0 }
        } catch (error) {
          return { code: null, stderr: error.message }
        }
      })
    }
    await this.untilWritten(() => this.journal.settle(entry.run_id))
    this.log({ event: 'run_removed', run_id: entry.run_id })
  }

  /**
   * Records a later phase of an entry already journaled, once and without retrying: startup
   * recovery removes every entry whatever it says, so a full disk must not hold up a removal or a
   * restart behind this write.
   */
  async noteInJournal(entry) {
    try {
      await this.journal.write(entry)
    } catch (error) {
      this.log({ event: 'journal_note_skipped', run_id: entry.run_id, error: error.message })
    }
  }

  async untilWritten(write) {
    await this.untilSucceeded('journal_write', async () => {
      try {
        await write()
        return { code: 0 }
      } catch (error) {
        return { code: null, stderr: error.message }
      }
    })
  }

  /** Removes the run's containers and retries until Docker lists none of them. */
  /**
   * Removes the run's containers and retries until an untruncated listing shows none of them.
   * A removal that hasn't got there within its deadline, for any reason (a hung `rm`, a failing
   * listing, a stalled Docker), gets the shared Docker restart. Results from an attempt that a
   * restart overtook are retried against the new engine, never acted on, and the deadline starts
   * again after each restart.
   */
  async removeContainers(entry) {
    const names = entryContainers(entry)
    let generation
    let since
    await this.untilSucceeded('removal', async () => {
      // Nothing seen before a recovery ends counts, and the deadline starts after it.
      while (this.dockerRecovery) {
        await this.dockerRecovery.catch(() => undefined)
      }
      if (this.restartGeneration !== generation) {
        generation = this.restartGeneration
        since = this.now()
      }
      await this.docker(['rm', '-f', ...names], { timeoutMs: REMOVE_TIMEOUT_MS })
      const listed = await this.docker(
        ['ps', '-a', '--no-trunc', '--format', '{{.Names}}', '--filter', 'name=bench-t'],
        { timeoutMs: LIST_TIMEOUT_MS },
      )
      if (this.restartGeneration !== generation || this.dockerRecovery) {
        return { code: null, stderr: 'Docker restarted during the attempt' }
      }
      if (listed.code === 0 && !listed.truncated) {
        const present = new Set(listed.stdout.split('\n'))
        const left = names.filter((name) => present.has(name))
        if (left.length === 0) {
          return { code: 0 }
        }
      }
      if (this.now() - since >= REMOVAL_DEADLINE_MS) {
        await this.recoverDocker(entry.run_id, 'removal_overdue')
        return { code: null, stderr: 'removal overdue; Docker restarted' }
      }
      return { code: 1, stderr: listed.truncated ? 'listing truncated' : listed.stderr }
    })
  }

  /**
   * One attempt at the receipt. A missing, malformed or mismatched claim is final and logged; any
   * other failure, such as a full disk, is retried, so a valid claim is never dropped.
   */
  async reapReceiptAttempt(entry) {
    try {
      const outcome = await this.writeReapReceipt(entry)
      if (outcome !== 'written' && outcome !== 'no_claim') {
        this.log({ event: 'reap_receipt_refused', run_id: entry.run_id, reason: outcome })
      }
      return { code: 0 }
    } catch (error) {
      return { code: null, stderr: error.message }
    }
  }

  /**
   * Writes the digest-bound `.reaped` receipt the coordinator needs to release the slot, only
   * after the worker is confirmed gone and only for the session file the peer named. Resolves
   * `written`, or why no receipt is due; rejects only on a failure worth retrying.
   */
  async writeReapReceipt(entry) {
    const claim = await readIfPresent(join(entry.turn_dir, 'reap/turn'))
    if (claim === null) {
      return 'no_claim'
    }
    const [digest, relative] = claim.split('\n')[0].trim().split(/\s+/)
    if (!DIGEST.test(digest ?? '') || !SESSION_RELATIVE.test(relative ?? '')) {
      return 'claim_invalid'
    }
    const session = join(sessionDirectory(entry.guest_dir, entry.route, 'peer'), relative)
    const contents = await readIfPresent(session)
    if (contents === null) {
      return 'session_missing'
    }
    if (contents.split('\n')[0] !== digest) {
      return 'claim_mismatch'
    }
    const temporary = `${session}.reaped.tmp`
    await rm(temporary, { force: true })
    const handle = await open(temporary, 'wx', 0o444)
    try {
      await handle.writeFile(digest + '\n')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, `${session}.reaped`)
    await syncDirectory(join(session, '..'))
    return 'written'
  }

  async close() {
    this.admission = { open: false }
    await this.journal.setAdmission(this.admission)
    return { open: false }
  }

  /** Opens admission only for the image digest the refresh helper installed. */
  async open(digest) {
    const config = await this.journal.config()
    if (typeof digest !== 'string' || !config?.digest || config.digest !== digest) {
      throw new KeeperError('digest_mismatch')
    }
    this.config = config
    this.admission = { open: true, digest }
    await this.journal.setAdmission(this.admission)
    return { open: true }
  }

  /**
   * Waits up to `waitMs` for the runs to end, stops any left, and answers drained only once the
   * journal is empty. Admission must be closed first, so nothing new can start meanwhile.
   */
  async drain(waitMs) {
    if (this.admission.open) {
      throw new KeeperError('admission_open')
    }
    if (!Number.isInteger(waitMs) || waitMs < 0) {
      throw new KeeperError('invalid_request')
    }
    await this.idle(waitMs)
    for (const runId of this.runs.keys()) {
      this.log({ event: 'drain_stop', run_id: runId })
      this.stopInBackground(runId)
    }
    await this.idle(DRAIN_REMOVAL_MS)
    if ((await this.journal.entries()).length > 0 || this.runs.size > 0) {
      throw new KeeperError('drain_incomplete')
    }
    return { drained: true }
  }

  /** Resolves once no run is left, or after `timeoutMs`. */
  async idle(timeoutMs) {
    const timeout = new AbortController()
    // Waking every waiter is harmless: each rechecks its own condition.
    const timer = setTimeout(() => {
      timeout.abort()
      this.runsChanged()
    }, timeoutMs)
    try {
      await this.untilRuns(() => this.runs.size === 0 || timeout.signal.aborted)
    } finally {
      clearTimeout(timer)
    }
  }

  /** Admission, the installed digest as the refresh helper last wrote it, and the journaled runs. */
  async status() {
    const config = await this.journal.config()
    return {
      open: this.admission.open,
      digest: config?.digest ?? null,
      runs: [...this.runs.values()].map(({ entry }) => ({
        run_id: entry.run_id,
        phase: entry.phase,
      })),
    }
  }
}
