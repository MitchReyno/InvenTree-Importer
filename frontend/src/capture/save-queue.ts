import {
  classifyFailure,
  leavesEarlierSendUnknown,
  refusedForAccess,
  type CommandFailure,
} from '#/operator/command-failure'

export type LaneStatus = 'saved' | 'pending' | 'saving' | 'invalid' | 'rejected'
/** `no_access`: nothing was applied, as the operator had no access; they choose when to try again. */
export type QueueBlock = 'conflict' | 'unconfirmed' | 'no_access'

export interface LaneSpec<P, R> {
  /**
   * One that reads before it writes asks `stillWanted` in between: the form may have gone. What it
   * adds to the payload has to be the same whenever the key is, because a retry repeats the request.
   */
  send: (
    payload: P,
    expectedRevision: string,
    key: string,
    stillWanted: () => boolean,
  ) => Promise<R>
  /** The batch revision that the acknowledged command produced from the expected revision. */
  revisionOf: (result: R, expectedRevision: string) => string
  /** Runs once the sent draft is cleared, so the owner can restate what was changed since. */
  onAcknowledged?: (result: R, payload: P) => void
  /** The server definitely refused this payload; it is not resent until it changes. */
  onRejected?: (payload: P, failure: CommandFailure) => void
  /** Something newer was saved first, so the owner can read what the operator has to decide about. */
  onConflict?: () => void
  /**
   * It replaces nothing that was saved, so it is sent during another lane's conflict and is never
   * in one: a revision that moved on refuses it like any other reason.
   */
  independent?: boolean
}

export interface QueueState {
  revision: string
  connected: boolean
  /** What the operator decides first. */
  blocked: QueueBlock | null
  /** A refused save waits for the operator's choice, whatever else they decide before it. */
  conflict: boolean
  /** The lane whose last request may or may not have been saved. */
  unconfirmed: string | null
  failure: CommandFailure | null
  /** Anything not yet acknowledged: drafts, invalid input, in-flight or blocked commands. */
  dirty: boolean
  lanes: Record<string, LaneStatus>
}

interface Request<P> {
  lane: string
  payload: P
  revision: string
  key: string
}

interface Lane<P, R> {
  spec: LaneSpec<P, R>
  /** What to send, or null when nothing differs from what is saved. */
  draft: { payload: P } | null
  invalid: boolean
  /** The idle wait has passed since the last edit, with or without a draft to send. */
  ready: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  rejected: { payload: P } | null
}

// Payload builders are deterministic, so serialized equality is structural equality here.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * One per-batch serialized owner for revision-checked commands. Each request freezes its
 * payload, expected revision and key; later edits wait for that acknowledgement and are sent
 * against the revision it produced. Uncertain outcomes block new commands until the exact
 * request is retried or dropped; conflicts wait for an explicit rebase, and hold back every lane
 * but an independent one.
 * Lost access holds every draft until the operator tries again, so none is sent by itself.
 * `held` says so: losing access or a refusal for it sets it, and trying again or having nothing
 * left to send, with access back, clears it.
 * The owner says what differs from the saved values, and null for nothing; the queue keeps no copy
 * of what is saved. A conflict with nothing left unsaved needs no choice, so it ends.
 */
export class SaveQueue {
  private revision: string
  private readonly debounceMs: number
  private connected = true
  private access = true
  private held = false
  private conflict = false
  private failure: CommandFailure | null = null
  // Lane payload types differ; each lane keeps its own spec and payload together.
  private readonly lanes = new Map<string, Lane<unknown, unknown>>()
  private inflight: Request<unknown> | null = null
  private uncertain: Request<unknown> | null = null
  private readonly listeners = new Set<() => void>()
  private generation = 0
  private suspended = false
  private disposed = false
  private cached: QueueState | null = null

  constructor({ revision, debounceMs = 500 }: { revision: string; debounceMs?: number }) {
    this.revision = revision
    this.debounceMs = debounceMs
  }

  register<P, R>(id: string, spec: LaneSpec<P, R>) {
    const existing = this.lanes.get(id)
    if (existing) {
      existing.spec = spec as unknown as LaneSpec<unknown, unknown>
      return
    }
    const lane: Lane<P, R> = {
      spec,
      draft: null,
      invalid: false,
      ready: false,
      timer: undefined,
      rejected: null,
    }
    this.lanes.set(id, lane as unknown as Lane<unknown, unknown>)
    this.changed()
  }

  /**
   * Records the latest valid input, or null when it is as saved; it is sent after the idle debounce
   * unless immediate. Null waits too: a save on its way can make it differ again.
   */
  update<P>(id: string, payload: P | null, { immediate = false } = {}) {
    const lane = this.lane<P>(id)
    lane.invalid = false
    clearTimeout(lane.timer)
    lane.draft = payload === null ? null : { payload }
    lane.ready = immediate
    if (!immediate) {
      lane.timer = setTimeout(() => {
        lane.ready = true
        this.pump()
      }, this.debounceMs)
    }
    this.changed()
    this.pump()
  }

  /** Restates waiting input once what is saved has changed; when it is sent stays as it was. */
  restate<P>(id: string, payload: P | null) {
    const lane = this.lane<P>(id)
    lane.draft = payload === null ? null : { payload }
    if (lane.invalid) {
      lane.invalid = false
      lane.ready = true
    }
    this.changed()
    this.pump()
  }

  /** Invalid input stays dirty and cancels any scheduled send of an earlier valid draft. */
  invalid(id: string) {
    const lane = this.lane(id)
    clearTimeout(lane.timer)
    lane.invalid = true
    lane.ready = false
    this.changed()
  }

  /** Holds every new dispatch (for example during IME composition); drafts keep their readiness. */
  suspend() {
    this.suspended = true
  }

  resume() {
    this.suspended = false
    this.pump()
  }

  /** What the lane is waiting to send, if anything. */
  waiting<P>(id: string) {
    return (this.lanes.get(id)?.draft?.payload ?? null) as P | null
  }

  /** Whether the lane has sent a request that isn't answered yet, or whose answer was lost. */
  awaitsAnswer(id: string) {
    return this.isInflight(id) || this.uncertain?.lane === id
  }

  /** Unsent drafts can be discarded locally; anything sent or unconfirmed needs its own recovery. */
  canDiscardLocally() {
    return this.inflight === null && !this.conflict && this.uncertain === null
  }

  /** Drops every unsent draft, keeping the revision; needs no server read. */
  discardDrafts() {
    if (!this.canDiscardLocally()) {
      return false
    }
    for (const lane of this.lanes.values()) {
      clearTimeout(lane.timer)
      lane.timer = undefined
      lane.draft = null
      lane.invalid = false
      lane.ready = false
      lane.rejected = null
    }
    this.failure = null
    this.changed()
    return true
  }

  /**
   * Drops what a lane waits to send and a request of its whose answer was lost, such as a logo the
   * operator gives up on. Whatever waited behind it goes.
   */
  discard(id: string) {
    const lane = this.lane(id)
    if (this.isInflight(id)) {
      return
    }
    clearTimeout(lane.timer)
    lane.draft = null
    lane.rejected = null
    lane.invalid = false
    lane.ready = false
    if (this.uncertain?.lane === id) {
      this.uncertain = null
      this.failure = null
    }
    this.changed()
    this.pump()
  }

  flush(id: string) {
    const lane = this.lane(id)
    if (!lane.invalid) {
      clearTimeout(lane.timer)
      lane.ready = true
      this.pump()
    }
  }

  /** While the operator has no access, and until they try again, nothing drafted is sent. */
  setAccess(access: boolean) {
    if (this.access === access) {
      return
    }
    this.access = access
    this.held ||= !access
    this.changed()
  }

  /** The operator chose to save what lost access held back. */
  tryAgain() {
    if (!this.isHolding() || !this.access || !this.connected) {
      return
    }
    this.held = false
    this.failure = null
    for (const lane of this.lanes.values()) {
      clearTimeout(lane.timer)
      lane.ready = !lane.invalid
    }
    this.changed()
    this.pump()
  }

  /** Resends the exact uncertain request: same payload, revision and key. */
  retry() {
    if (this.disposed || !this.uncertain || this.inflight || !this.connected) {
      return
    }
    this.failure = null
    this.dispatch(this.uncertain)
  }

  /** Explicit human decision to keep local drafts and send them against a newer revision. */
  rebase(revision: string) {
    if (this.inflight) {
      return
    }
    this.revision = revision
    this.conflict = false
    this.failure = null
    this.uncertain = null
    for (const lane of this.lanes.values()) {
      lane.rejected = null
      lane.ready = !lane.invalid
    }
    this.changed()
    this.pump()
  }

  /** Explicit discard: takes a newer revision and drops every local draft and intent. */
  reset(revision: string) {
    this.generation += 1
    this.inflight = null
    this.uncertain = null
    this.conflict = false
    this.failure = null
    this.revision = revision
    for (const lane of this.lanes.values()) {
      clearTimeout(lane.timer)
      lane.draft = null
      lane.invalid = false
      lane.ready = false
      lane.rejected = null
    }
    this.changed()
  }

  setConnected(connected: boolean) {
    if (this.connected === connected) {
      return
    }
    this.connected = connected
    this.changed()
    this.pump()
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  state(): QueueState {
    if (this.cached) {
      return this.cached
    }
    const lanes: Record<string, LaneStatus> = {}
    const blocked = this.blockedBy()
    let dirty = this.inflight !== null || blocked !== null
    for (const [id, lane] of this.lanes) {
      lanes[id] = this.status(id, lane)
      dirty ||= lanes[id] !== 'saved'
    }
    this.cached = {
      revision: this.revision,
      connected: this.connected,
      blocked,
      conflict: this.conflict,
      unconfirmed: this.isUnconfirmed() ? this.uncertain!.lane : null,
      failure: this.failure,
      dirty,
      lanes,
    }
    return this.cached
  }

  /** Re-admits dispatch when an effect replays (StrictMode) after a cleanup disposed the queue. */
  activate() {
    this.disposed = false
    this.pump()
  }

  /** Stops timers and dispatch; an unmounted editor never sends or adopts a late receipt. */
  dispose() {
    this.disposed = true
    this.generation += 1
    for (const lane of this.lanes.values()) {
      clearTimeout(lane.timer)
    }
  }

  private status(id: string, lane: Lane<unknown, unknown>): LaneStatus {
    if (lane.invalid) {
      return 'invalid'
    }
    if (this.isInflight(id)) {
      return 'saving'
    }
    if (lane.rejected && lane.draft && same(lane.rejected.payload, lane.draft.payload)) {
      return 'rejected'
    }
    return lane.draft || this.uncertain?.lane === id ? 'pending' : 'saved'
  }

  private lane<P>(id: string) {
    const lane = this.lanes.get(id)
    if (!lane) {
      throw new Error(`save_queue_lane_unknown:${id}`)
    }
    return lane as Lane<P, unknown>
  }

  private hasDraft() {
    return [...this.lanes.values()].some((lane) => lane.draft !== null)
  }

  private isUnconfirmed() {
    return this.uncertain !== null && this.inflight === null
  }

  /** A held lane that a conflict doesn't stop comes first, because a choice there waits for it. */
  private blockedBy(): QueueBlock | null {
    if (this.isUnconfirmed()) {
      return 'unconfirmed'
    }
    const independent = [...this.lanes.values()].some((lane) => lane.draft && lane.spec.independent)
    if (this.isHolding() && (!this.conflict || independent)) {
      return 'no_access'
    }
    return this.conflict ? 'conflict' : null
  }

  private isHolding() {
    return this.held && this.hasDraft()
  }

  private isInflight(id: string) {
    return this.inflight?.lane === id
  }

  private pump() {
    const waiting = this.uncertain !== null || this.held || !this.connected
    if (this.disposed || this.suspended || this.inflight || waiting) {
      return
    }
    for (const [id, lane] of this.lanes) {
      const draft = lane.draft
      if (!draft || !lane.ready || lane.invalid) {
        continue
      }
      if (this.conflict && !lane.spec.independent) {
        continue
      }
      if (lane.rejected && same(lane.rejected.payload, draft.payload)) {
        continue
      }
      this.dispatch({
        lane: id,
        payload: draft.payload,
        revision: this.revision,
        key: crypto.randomUUID(),
      })
      return
    }
  }

  private dispatch(request: Request<unknown>) {
    const lane = this.lane(request.lane)
    const generation = this.generation
    this.inflight = request
    this.changed()

    const stillWanted = () => generation === this.generation

    lane.spec.send(request.payload, request.revision, request.key, stillWanted).then(
      (result) => {
        if (generation !== this.generation) {
          return
        }
        this.inflight = null
        this.uncertain = null
        this.revision = lane.spec.revisionOf(result, request.revision)
        lane.rejected = null
        if (lane.draft && same(lane.draft.payload, request.payload)) {
          lane.draft = null
        }
        lane.spec.onAcknowledged?.(result, request.payload)
        this.changed()
        this.pump()
      },
      (error: unknown) => {
        if (generation !== this.generation) {
          return
        }
        this.inflight = null
        const failure = classifyFailure(error)
        this.failure = failure
        // A refused retry's first attempt may still have applied, unless the refusal says not.
        const unknown =
          failure.kind === 'uncertain' ||
          (this.uncertain !== null && !refusedForAccess(error) && leavesEarlierSendUnknown(error))
        let refused = false
        if (unknown) {
          this.uncertain = request
        } else if (refusedForAccess(error)) {
          // A retry's first attempt may still have applied, so only that exact request may follow.
          this.held = true
        } else if (failure.kind === 'conflict' && !lane.spec.independent) {
          this.conflict = true
          this.uncertain = null
        } else {
          this.uncertain = null
          lane.rejected = { payload: request.payload }
          refused = failure.kind !== 'boundary'
        }
        this.changed()
        if (refused) {
          lane.spec.onRejected?.(request.payload, failure)
        }
        if (this.conflict) {
          lane.spec.onConflict?.()
        }
        this.pump()
      },
    )
  }

  private changed() {
    const undecided = [...this.lanes.values()].some(
      (lane) => !lane.spec.independent && (lane.draft !== null || lane.invalid),
    )
    if (this.conflict && !undecided) {
      this.conflict = false
      this.failure = null
    }
    if (this.access && !this.inflight && !this.hasDraft()) {
      this.held = false
    }
    this.cached = null
    for (const listener of this.listeners) {
      listener()
    }
  }
}
