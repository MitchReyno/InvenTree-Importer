import { clock } from '#/time/clock.ts'
import { performance } from 'node:perf_hooks'
import { setImmediate as nextTask } from 'node:timers/promises'
import { strictJson } from '@invimport/contracts/json'
import {
  assertRawOutputCapture,
  storedPrefixEnd,
  storedSuffixStart,
  storedTextBytes,
  type RawOutputCaptureDto,
} from '@invimport/contracts'
import {
  frameText,
  sizeMarker,
  STEP_MAX_BYTES,
  utf8Bytes,
  withinWalkLimits,
  type RawOutputProvider,
  type WorkBudget,
} from './frames.ts'
import {
  decodedFully,
  decodedWithStarts,
  Redactor,
  startOf,
  edited,
  editedFrom,
  tooDeeplyEscaped,
  type KnownSecret,
  type TextEdit,
} from './redaction.ts'

export type { RawOutputProvider } from './frames.ts'

/**
 * Every bound the recorder applies, in one place. The head, tail and stderr budgets are stored
 * bytes, the JSON-escaped UTF-8 the kept text adds to the record; the rest are bytes as captured.
 */
export const RAW_OUTPUT_LIMITS = {
  /** Stdout's first whole lines, markers included; the live head counts them as captured. */
  headBytes: 64 * 1024,
  /** Stdout's last whole lines, the gap and closing markers included. */
  tailBytes: 512 * 1024,
  /** Stderr's last bytes, markers included. */
  stderrBytes: 64 * 1024,
  /** Raw line bytes held for the tail until the CLI closes, oldest dropped first. */
  ringBytes: 8 * 1024 * 1024,
  /** Enough 64-byte lines to fill the tail. */
  ringLines: 8192,
  /** Text walked at close, newest line first. */
  closeWalkBytes: 8 * 1024 * 1024,
  /** All scanning, parsing, redaction and serialization for one turn. */
  workBytes: 16 * 1024 * 1024,
  /** The work backstop: finalization past it keeps what it has and is marked incomplete. */
  finalizeMs: 500,
  /** The longest the final credential-store read may take. */
  storeReadMs: 200,
  /** How long a caller waits for a pending capture once its result is latched. */
  waitMs: 500,
} as const

/** Room kept in the tail for the gap marker and the closing marker. */
const TAIL_MARKER_RESERVE_BYTES = 256
/** Room kept in stderr's tail for its omission marker. */
const STDERR_MARKER_RESERVE_BYTES = 64

export type StdoutRefusal = 'output limit' | 'frame limit' | 'queue limit'

/**
 * What `AgentChild` reports about one turn's output. Every call is cheap while the turn runs:
 * lines are kept as raw bytes and counted, never parsed or redacted, and nothing is kept once the
 * capture cutoff has passed.
 */
export interface ChildOutputTap {
  /** The provider CLI itself is known to be running. */
  providerStarted(): void
  /** A stdout chunk, counted before anything else is decided about it. */
  stdoutChunk(bytes: number): void
  /** A whole line `AgentChild` accepted, with the frame it parsed. `line` may be a view. */
  stdoutLine(line: Buffer, frame: unknown): void
  /** A whole line that wasn't valid JSON, without its newline, and the rest of its chunk. */
  stdoutInvalidLine(bytes: number, restBytes: number): void
  /** Bytes `AgentChild` refused, with the limit they passed. */
  stdoutRefused(bytes: number, reason: StdoutRefusal): void
  /** A partial line still buffered when the turn failed or was cancelled. */
  stdoutPartialLine(bytes: number): void
  /** Output read after a failure, counted and never kept. */
  stdoutDiscarded(bytes: number): void
  /** The last line had no newline when the CLI closed. */
  stdoutUnterminated(bytes: number): void
  /** A stderr chunk; `accepted` is false once it passed the limit or followed a failure. */
  stderrChunk(chunk: Buffer, accepted: boolean): void
  /** The output ended early: a refusal, another failure, cancellation or a reap. */
  endedEarly(): void
}

/** Where the record's text may come from, decided by the turn's credential route. */
export type RawOutputRoute =
  | { kind: 'text' }
  | {
      kind: 'claude_vm_subscription'
      /** Reads the token version mounted for the turn at finalization, giving up after `timeoutMs`. */
      readStore: (timeoutMs: number, signal?: AbortSignal) => Promise<string | undefined>
    }
  | { kind: 'withheld' }

/**
 * A turn's raw-output capture cutoff on the local process's monotonic `clock.now()` origin.
 * Branded so wall-clock epoch values and unanchored durations cannot be passed by accident.
 */
export type RawOutputCutoff = number & { readonly __brand: 'RawOutputCutoff' }

/** Creates a local monotonic `RawOutputCutoff` from a `clock.now()` reading plus a duration. */
export function rawOutputCutoff(atMonotonicMs: number): RawOutputCutoff {
  return atMonotonicMs as RawOutputCutoff
}

export interface RawOutputRecorderOptions {
  provider: RawOutputProvider
  route: RawOutputRoute
  /** Values known to be secret: the capability, credentials and secret-named environment values. */
  secrets: readonly KnownSecret[]
  /** Home directories, each shown as `~`: the CLI's and the runtime's own. */
  homes?: readonly string[]
  /** The turn's capture cutoff, a `clock.now()` reading; output after it is counted, not kept. */
  cutoff?: RawOutputCutoff
}

type StdoutEntry =
  | { kind: 'line'; raw: Buffer }
  /** A line too long to inspect, kept as its size alone without copying its bytes. */
  | { kind: 'sized'; bytes: number }
  | { kind: 'marker'; text: string }
  /** A head line already walked at close that didn't fit the head, offered to the tail. */
  | { kind: 'walked'; text: string; bytes: number }

/** The bytes of stdout an entry stands for. */
function entryBytes(entry: StdoutEntry) {
  if (entry.kind === 'line') {
    return entry.raw.length
  }
  if (entry.kind === 'sized' || entry.kind === 'walked') {
    return entry.bytes
  }
  return 0
}

/** The head room an entry takes while the turn runs, judged by its raw size plus its newline. */
function headRoom(entry: StdoutEntry) {
  if (entry.kind === 'line') {
    return entry.raw.length + 1
  }
  if (entry.kind === 'sized') {
    return utf8Bytes(sizeMarker(entry.bytes, 'frame')) + 1
  }
  return utf8Bytes(entry.text) + 1
}

let captureUnits: Promise<void> = Promise.resolve()

/**
 * Waits for this process's next capture unit: one per event-loop turn, across every recorder, so
 * finalizations running at once take turns with each other and with every other callback.
 */
export function nextCaptureUnit(): Promise<void> {
  const unit = captureUnits.then(() => new Promise<void>((resolve) => setImmediate(resolve)))
  captureUnits = unit
  return unit
}

/** Work charged before each step against the turn's budget, refusing any step over 1 MiB. */
class TurnBudget implements WorkBudget {
  private spent = 0

  constructor(private readonly total: number) {}

  charge(bytes: number) {
    if (bytes > STEP_MAX_BYTES || this.spent + bytes > this.total) {
      return false
    }
    this.spent += bytes
    return true
  }
}

/**
 * The bytes at `at` that decode to one character: a whole UTF-8 sequence, or the ill-formed start
 * of one that the decoder replaces with a single U+FFFD.
 */
function sequenceLength(bytes: Buffer, at: number) {
  const lead = bytes[at]!
  let following = 0
  // The second byte's range is narrower after some leads; the rest are always 0x80 to 0xBF.
  let low = 0x80
  let high = 0xbf
  if (lead >= 0xc2 && lead <= 0xdf) {
    following = 1
  } else if (lead >= 0xe0 && lead <= 0xef) {
    following = 2
    low = lead === 0xe0 ? 0xa0 : low
    high = lead === 0xed ? 0x9f : high
  } else if (lead >= 0xf0 && lead <= 0xf4) {
    following = 3
    low = lead === 0xf0 ? 0x90 : low
    high = lead === 0xf4 ? 0x8f : high
  }
  let length = 1
  while (length <= following && bytes[at + length]! >= low && bytes[at + length]! <= high) {
    length += 1
    low = 0x80
    high = 0xbf
  }
  return length
}

/**
 * Counts how many of `bytes` come before a UTF-16 unit of the text they decode to. It walks on
 * from the last count, so ask for units in ascending order.
 */
function byteCounter(bytes: Buffer) {
  let at = 0
  let units = 0
  return (index: number) => {
    while (units < index && at < bytes.length) {
      const length = sequenceLength(bytes, at)
      // Only a whole four-byte sequence decodes to a surrogate pair.
      units += length === 4 ? 2 : 1
      at += length
    }
    return at
  }
}

/** How many of `bytes` come before the UTF-16 unit at `index` of the text they decode to. */
function bytesBefore(bytes: Buffer, index: number) {
  return byteCounter(bytes)(index)
}

/** Entries counted or gathered between slicer checks, so bookkeeping keeps to the unit bound. */
const BOOKKEEPING_STRIDE = 256

/** Yields when a slice of work has run; false once the capture is lost. */
type Slicer = () => Promise<boolean>

/**
 * How long one capture unit runs before it waits for its next turn: whole lines are processed
 * until this much time has passed, so a unit is at most this plus one line's work.
 */
const UNIT_MS = 1

function slicer(lost: () => boolean): Slicer {
  // The first call waits for a unit too, so no finalization starts outside the queue.
  let since = Number.NEGATIVE_INFINITY
  return async () => {
    // eslint-disable-next-line no-restricted-properties -- real time: the slicer yields after 1 ms of real work
    if (performance.now() - since >= UNIT_MS) {
      await nextCaptureUnit()
      // eslint-disable-next-line no-restricted-properties -- real time: the slicer yields after 1 ms of real work
      since = performance.now()
    }
    return !lost()
  }
}

/** A view that can't be decoded; the last check treats it as a leak. */
const TOO_DEEP = '\u0000too deeply escaped'

/** Every string and property name in a parsed value, each also with its escapes undone. */
function collectStrings(value: unknown, into: string[]) {
  if (typeof value === 'string') {
    into.push(value, decodedFully(value) ?? TOO_DEEP)
  } else if (Array.isArray(value)) {
    value.forEach((item) => collectStrings(item, into))
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      into.push(key, decodedFully(key) ?? TOO_DEEP)
      collectStrings(item, into)
    }
  }
}

/** The bytes a kept line adds to the stored record, with its separating `\n`. */
function storedLineBytes(text: string) {
  return storedTextBytes(text) + 2
}

/**
 * One turn's bounded, redacted record of what its CLI printed. `AgentChild` feeds it through
 * `ChildOutputTap`; `finalize` builds the record after the turn's result is latched.
 */
export class RawOutputRecorder implements ChildOutputTap {
  private readonly redactor: Redactor
  private readonly budget = new TurnBudget(RAW_OUTPUT_LIMITS.workBytes)
  private readonly withheld: boolean
  private started = false
  private detached = false
  private incomplete = false
  private early = false

  /** The first entries, raw, within the head's size; walked only at close. */
  private readonly head: StdoutEntry[] = []
  private headBytes = 0
  private headOpen = true
  /**
   * The tail's candidates in fixed slots, `ringCount` of them from `ringFirst` on. Evicting the
   * oldest clears its slot, so its bytes are released at once, in constant work.
   */
  private readonly ring: (StdoutEntry | undefined)[] = new Array(RAW_OUTPUT_LIMITS.ringLines)
  private ringFirst = 0
  private ringCount = 0
  private ringBytes = 0

  private stdoutReadBytes = 0
  private stdoutRefusedBytes = 0
  private stdoutOmittedBytes = 0
  private linesRead = 0
  private linesOmitted = 0
  private discardedBytes = 0

  private readonly stderr: Buffer[] = []
  private stderrReadBytes = 0
  private stderrRefusedBytes = 0

  /** The CLI whose output this records. */
  get provider() {
    return this.options.provider
  }

  constructor(private readonly options: RawOutputRecorderOptions) {
    this.redactor = new Redactor(options.secrets, options.homes)
    this.withheld = options.route.kind === 'withheld'
  }

  /** Runs one tap's work; an exception detaches the recorder and marks the record incomplete. */
  private guarded(work: () => void) {
    if (this.detached) {
      return
    }
    try {
      work()
    } catch {
      this.detached = true
      this.incomplete = true
    }
  }

  providerStarted() {
    this.started = true
  }

  stdoutChunk(bytes: number) {
    this.started = true
    this.stdoutReadBytes += bytes
  }

  stdoutLine(line: Buffer, _frame: unknown) {
    this.linesRead += 1
    if (this.withheld) {
      return
    }
    if (this.pastCutoff()) {
      this.stdoutOmittedBytes += line.length
      this.linesOmitted += 1
      return
    }
    this.guarded(() => this.acceptLine(line))
  }

  /** Whether the turn's capture cutoff has passed, after which nothing more is kept. */
  private pastCutoff() {
    return this.options.cutoff !== undefined && clock.now() >= this.options.cutoff
  }

  stdoutInvalidLine(bytes: number, restBytes: number) {
    this.linesRead += 1
    // Its newline too, as for every other refused line.
    this.stdoutRefusedBytes += bytes + 1 + restBytes
    this.marker(sizeMarker(bytes, 'invalid'))
    if (restBytes > 0) {
      this.marker(`[raw-output: ${restBytes} bytes refused: after an invalid line]`)
    }
  }

  stdoutRefused(bytes: number, reason: StdoutRefusal) {
    this.stdoutRefusedBytes += bytes
    this.marker(`[raw-output: ${bytes} bytes refused: ${reason}]`)
  }

  stdoutPartialLine(bytes: number) {
    this.stdoutRefusedBytes += bytes
    this.marker(`[raw-output: ${bytes} bytes refused: partial line]`)
  }

  stdoutDiscarded(bytes: number) {
    this.stdoutReadBytes += bytes
    this.stdoutRefusedBytes += bytes
    this.discardedBytes += bytes
  }

  stdoutUnterminated(bytes: number) {
    this.linesRead += 1
    this.stdoutRefusedBytes += bytes
    this.marker(`[raw-output: unterminated line: ${bytes} bytes]`)
  }

  stderrChunk(chunk: Buffer, accepted: boolean) {
    this.stderrReadBytes += chunk.length
    if (!accepted) {
      this.stderrRefusedBytes += chunk.length
      // What was kept may end partway through a secret this chunk would have finished.
      this.early = true
      return
    }
    if (this.withheld) {
      return
    }
    if (this.pastCutoff()) {
      this.stderrRefusedBytes += chunk.length
      this.early = true
      return
    }
    this.guarded(() => {
      const owned = Buffer.allocUnsafeSlow(chunk.length)
      chunk.copy(owned)
      this.stderr.push(owned)
    })
  }

  endedEarly() {
    this.early = true
  }

  private marker(text: string) {
    if (this.withheld || this.pastCutoff()) {
      return
    }
    this.guarded(() => this.keep({ kind: 'marker', text }))
  }

  /** A line's bytes, copied once; a line over the step limit keeps only its size. */
  private acceptLine(line: Buffer) {
    if (line.length > STEP_MAX_BYTES) {
      this.keep({ kind: 'sized', bytes: line.length })
      return
    }
    const owned = Buffer.allocUnsafeSlow(line.length)
    line.copy(owned)
    this.keep({ kind: 'line', raw: owned })
  }

  /**
   * The head takes entries while their raw sizes fit; after that, entries join the ring, whose
   * byte budget counts them. Nothing is walked here.
   */
  private keep(entry: StdoutEntry) {
    if (this.headOpen) {
      const room = headRoom(entry)
      const fits = this.headBytes + room <= RAW_OUTPUT_LIMITS.headBytes
      // A line over the head's budget goes to the ring, whose budget counts its bytes.
      if (fits) {
        this.head.push(entry)
        this.headBytes += room
        return
      }
      this.headOpen = false
    }
    this.pushRing(entry)
  }

  /**
   * A line longer than its part's whole budget, cut on a character boundary with a marker, both
   * checked; together they store in `budget` bytes.
   */
  private cutLine(text: string, budget: number) {
    const marker = this.checkedLine(
      `[raw-output: line cut, ${utf8Bytes(text)} bytes before the cut]`,
    )
    const room = budget - storedLineBytes(marker) - 2
    const start = this.checkedLine(text.slice(0, storedPrefixEnd(text, Math.max(0, room))))
    // A withheld marker can outgrow the start it replaces; then the marker stands alone.
    return storedLineBytes(start) + storedLineBytes(marker) <= budget ? [start, marker] : [marker]
  }

  private pushRing(entry: StdoutEntry) {
    if (this.ringCount === RAW_OUTPUT_LIMITS.ringLines) {
      this.evictOldest()
    }
    const slot = (this.ringFirst + this.ringCount) % RAW_OUTPUT_LIMITS.ringLines
    this.ring[slot] = entry
    this.ringCount += 1
    this.ringBytes += entry.kind === 'line' ? entry.raw.length : 0
    while (this.ringBytes > RAW_OUTPUT_LIMITS.ringBytes) {
      this.evictOldest()
    }
  }

  private evictOldest() {
    const dropped = this.ring[this.ringFirst]!
    this.ring[this.ringFirst] = undefined
    this.ringFirst = (this.ringFirst + 1) % RAW_OUTPUT_LIMITS.ringLines
    this.ringCount -= 1
    if (dropped.kind === 'line') {
      this.ringBytes -= dropped.raw.length
    }
    this.omitLine(dropped)
  }

  /** The tail's candidates, oldest first, gathered within the slicer's units. */
  private async tailCandidates(overflow: StdoutEntry[], slice: Slicer) {
    const entries: StdoutEntry[] = []
    for (let index = 0; index < overflow.length; index += 1) {
      if (index % BOOKKEEPING_STRIDE === 0 && !(await slice())) {
        return undefined
      }
      entries.push(overflow[index]!)
    }
    for (let index = 0; index < this.ringCount; index += 1) {
      if (index % BOOKKEEPING_STRIDE === 0 && !(await slice())) {
        return undefined
      }
      entries.push(this.ring[(this.ringFirst + index) % RAW_OUTPUT_LIMITS.ringLines]!)
    }
    return entries
  }

  /**
   * Builds the record once the turn's result is latched. Returns undefined when the provider
   * never started, the capture cutoff passes, or `stop` aborts. Bounded by the work budget and
   * the 500 ms backstop, past which the rest is size markers and the record is incomplete.
   */
  async finalize(
    stop: AbortSignal,
    cutoff: RawOutputCutoff,
  ): Promise<RawOutputCaptureDto | undefined> {
    const started = clock.now()

    const lost = () => stop.aborted || clock.now() >= cutoff

    if (!this.started || lost()) {
      return undefined
    }
    if (this.withheld) {
      return this.withheldRecord()
    }
    // Every line is walked after this, so each sees every token known by the end of the turn.
    await this.learnFinalToken(started, stop, cutoff)
    if (lost()) {
      return undefined
    }

    const overBackstop = () => clock.now() - started > RAW_OUTPUT_LIMITS.finalizeMs

    // Stderr's redaction is a unit of its own, as it reads the whole accepted stream at once. It
    // comes first, so its share of the work budget is charged before stdout's walk can spend it.
    await nextCaptureUnit()
    if (lost()) {
      return undefined
    }
    // A slicer of its own, so stderr's check waits for a unit rather than borrow stdout's.
    const stderr = await this.stderrText(slicer(lost))
    if (!stderr) {
      return undefined
    }

    const slice = slicer(lost)
    const walk = { walked: 0 }
    const head = await this.buildHead(overBackstop, slice, walk)
    const candidates = head && (await this.tailCandidates(head.overflow, slice))
    const tail = candidates && (await this.buildTail(candidates, overBackstop, slice, walk))
    if (!head || !tail || !(await slice())) {
      return undefined
    }
    // Joining and measuring the whole text is a unit of its own.
    await nextCaptureUnit()
    if (lost()) {
      return undefined
    }
    const stdoutText = [...head.lines, ...tail].join('\n')
    // So is building and checking the whole record.
    await nextCaptureUnit()
    if (lost()) {
      return undefined
    }
    const record: RawOutputCaptureDto = {
      stdout: {
        text: stdoutText,
        bytes_read: this.stdoutReadBytes,
        bytes_kept: utf8Bytes(stdoutText),
        bytes_omitted: this.stdoutOmittedBytes,
        bytes_refused: this.stdoutRefusedBytes,
        lines_read: this.linesRead,
        lines_omitted: this.linesOmitted,
      },
      stderr: {
        text: stderr.text,
        bytes_read: this.stderrReadBytes,
        bytes_kept: utf8Bytes(stderr.text),
        bytes_omitted: stderr.omitted,
        bytes_refused: this.stderrRefusedBytes,
      },
      redactions: this.redactor.replacements,
      incomplete: this.incomplete,
    }
    assertRawOutputCapture(record)
    return record
  }

  private withheldRecord(): RawOutputCaptureDto {
    return {
      stdout: {
        text: '',
        bytes_read: this.stdoutReadBytes,
        bytes_kept: 0,
        bytes_omitted: 0,
        bytes_refused: this.stdoutRefusedBytes,
        lines_read: this.linesRead,
        lines_omitted: 0,
      },
      stderr: {
        text: '',
        bytes_read: this.stderrReadBytes,
        bytes_kept: 0,
        bytes_omitted: 0,
        bytes_refused: this.stderrRefusedBytes,
      },
      redactions: 0,
      incomplete: this.incomplete,
      withheld: 'credentials_unestablished',
    }
  }

  /**
   * The Claude VM route's second read of the token version mounted for the turn. A read that
   * fails or is abandoned leaves the tokens already known and the patterns, and an incomplete
   * record.
   * TODO(#720): the mounted version never changes, so a token saved during the turn is not learned.
   */
  private async learnFinalToken(started: number, stop: AbortSignal, cutoff: RawOutputCutoff) {
    const route = this.options.route
    if (route.kind !== 'claude_vm_subscription') {
      return false
    }
    const now = clock.now()
    const remaining = Math.min(RAW_OUTPUT_LIMITS.finalizeMs - (now - started), cutoff - now)
    const timeoutMs = Math.max(0, Math.min(RAW_OUTPUT_LIMITS.storeReadMs, remaining))
    try {
      const token = await route.readStore(timeoutMs, stop)
      const known = this.redactor.knownForms().length
      if (token) {
        this.redactor.add([{ value: token, label: 'claude token' }])
      }
      return this.redactor.knownForms().length !== known
    } catch {
      this.incomplete = true
      return false
    }
  }

  /**
   * The head's entries walked and checked in order, kept while their stored text fits the head;
   * a first line longer than the head is cut. The rest, already walked, are offered to the tail.
   */
  private async buildHead(overBackstop: () => boolean, slice: Slicer, walk: { walked: number }) {
    const budget = RAW_OUTPUT_LIMITS.headBytes
    const lines: string[] = []
    const overflow: StdoutEntry[] = []
    let keptBytes = 0
    for (const entry of this.head) {
      if (!(await slice())) {
        return undefined
      }
      const text = this.checkedLine(this.closeEntryText(entry, walk.walked, overBackstop))
      walk.walked += entry.kind === 'line' ? entry.raw.length : 0
      const size = storedLineBytes(text)
      const fits = !overflow.length && keptBytes + size <= budget
      if (fits) {
        lines.push(text)
        keptBytes += size
      } else if (!lines.length && !overflow.length) {
        lines.push(...this.cutLine(text, budget))
        keptBytes = budget
      } else {
        overflow.push({ kind: 'walked', text, bytes: entryBytes(entry) })
      }
    }
    return { lines, overflow }
  }

  /** The tail, newest line first, then put back in order with the gap marker before it. */
  private async buildTail(
    entries: StdoutEntry[],
    overBackstop: () => boolean,
    slice: Slicer,
    walk: { walked: number },
  ) {
    const budget = RAW_OUTPUT_LIMITS.tailBytes - TAIL_MARKER_RESERVE_BYTES
    const kept: string[] = []
    let keptBytes = 0
    let index = entries.length - 1
    for (; index >= 0; index -= 1) {
      if (!(await slice())) {
        return undefined
      }
      const entry = entries[index]!
      const text = this.checkedLine(this.closeEntryText(entry, walk.walked, overBackstop))
      walk.walked += entry.kind === 'line' ? entry.raw.length : 0
      const size = storedLineBytes(text)
      if (keptBytes + size > budget) {
        if (!kept.length) {
          // Kept newest first, so the cut line's two parts go in reverse.
          kept.push(...this.cutLine(text, budget).reverse())
          index -= 1
        }
        break
      }
      kept.push(text)
      keptBytes += size
    }
    // Checked on entry, then every 256 entries counted, so a unit's last line isn't followed by
    // up to a stride of uncounted bookkeeping.
    for (let counted = 0; index >= 0; index -= 1, counted += 1) {
      if (counted % BOOKKEEPING_STRIDE === 0 && !(await slice())) {
        return undefined
      }
      this.omitLine(entries[index]!)
    }
    // Put in order, the gap marker first, with the same stride as the walks above.
    const ordered: string[] = []
    if (this.stdoutOmittedBytes > 0) {
      ordered.push(
        this.checkedLine(
          `[raw-output: ${this.linesOmitted} lines, ${this.stdoutOmittedBytes} bytes omitted]`,
        ),
      )
    }
    for (let from = kept.length - 1; from >= 0; from -= 1) {
      if ((kept.length - 1 - from) % BOOKKEEPING_STRIDE === 0 && !(await slice())) {
        return undefined
      }
      ordered.push(kept[from]!)
    }
    if (this.discardedBytes > 0) {
      ordered.push(
        this.checkedLine(
          `[raw-output: ${this.discardedBytes} bytes read after the failure, not kept]`,
        ),
      )
    }
    return ordered
  }

  private omitLine(entry: StdoutEntry) {
    if (entry.kind !== 'marker') {
      this.stdoutOmittedBytes += entryBytes(entry)
      this.linesOmitted += 1
    }
  }

  /** One ring entry at close: scanned, then parsed and walked if it is within every limit. */
  private closeEntryText(entry: StdoutEntry, walked: number, overBackstop: () => boolean) {
    if (entry.kind === 'marker' || entry.kind === 'walked') {
      return entry.text
    }
    if (entry.kind === 'sized') {
      return sizeMarker(entry.bytes, 'frame')
    }
    const bytes = entry.raw.length
    if (this.detached || overBackstop()) {
      this.incomplete = true
      return sizeMarker(bytes, 'frame')
    }
    const withinWalk = walked + bytes <= RAW_OUTPUT_LIMITS.closeWalkBytes
    // The scan and the parse are each charged before they run.
    if (!withinWalk || !this.budget.charge(bytes) || !withinWalkLimits(entry.raw)) {
      return sizeMarker(bytes, 'frame')
    }
    if (!this.budget.charge(bytes)) {
      return sizeMarker(bytes, 'frame')
    }
    let frame: unknown
    try {
      frame = strictJson(entry.raw.toString('utf8'), STEP_MAX_BYTES)
    } catch {
      return sizeMarker(bytes, 'frame')
    }
    try {
      return frameText(this.options.provider, frame, bytes, this.redactor, this.budget)
    } catch {
      this.incomplete = true
      return sizeMarker(bytes, 'frame')
    }
  }

  /**
   * The record's last check, whatever path a line took, run before the line is measured: the
   * line, as written, with its escapes undone, and as the strings and keys it parses to, must
   * hold no piece of a known value and no credential pattern. A line that does keeps only its
   * size. Bounded by the output the recorder keeps, so it runs outside the work budget.
   */
  private checkedLine(line: string, size = () => utf8Bytes(line)) {
    if (!line || !this.leaksIn(line)) {
      return line
    }
    // The marker is checked too; one that would itself match keeps nothing.
    const marker = `[raw-output: line withheld, ${size()} bytes]`
    return this.leaksIn(marker) ? '' : marker
  }

  /**
   * The lines of `text` the last check withholds, each with what replaces it. One line per slicer
   * check, so even finding a line waits its unit. `printedBefore` gives the bytes printed before
   * a character of `text`, asked in ascending order.
   */
  private async withheldLines(text: string, slice: Slicer, printedBefore: (at: number) => number) {
    const withheld: TextEdit[] = []
    for (let start = 0; start <= text.length;) {
      if (!(await slice())) {
        return undefined
      }
      const newline = text.indexOf('\n', start)
      const end = newline === -1 ? text.length : newline
      const line = text.slice(start, end)
      const lineStart = start
      const checked = this.checkedLine(line, () => {
        const before = printedBefore(lineStart)
        return printedBefore(end) - before
      })
      if (checked !== line) {
        withheld.push({ start, end, text: checked })
      }
      start = end + 1
    }
    return withheld
  }

  private leaksIn(line: string) {
    const views = [line, decodedFully(line) ?? TOO_DEEP]
    try {
      collectStrings(JSON.parse(line), views)
    } catch {
      /* Not JSON: its text views are enough. */
    }
    return views.some((view) => view === TOO_DEEP || this.redactor.leaks(view))
  }

  /**
   * Stderr redacted whole, each line checked, then its newest stored bytes. Output that ended
   * early has its unresolved suffix, which could be the start of a secret, replaced by a cut
   * marker first. Omitted, cut and withheld bytes are counted as printed, not as decoded or
   * redacted. The omitted ones are all before the first character the kept text stands for.
   */
  private async stderrText(slice: Slicer) {
    const printed = Buffer.concat(this.stderr)
    // Decoded first, so the cut reads the one form the record keeps.
    const raw = printed.toString('utf8')
    const kept = decodedWithStarts(raw)
    if (kept === undefined) {
      this.incomplete = true
      const marker = this.checkedLine(tooDeeplyEscaped(raw, printed.length))
      return { text: marker, omitted: printed.length }
    }
    // Charged once for the suffix scan and once for redaction, before either runs.
    if (!this.budget.charge(Math.min(2 * utf8Bytes(kept.text), STEP_MAX_BYTES))) {
      this.incomplete = true
      return { text: '', omitted: printed.length }
    }
    // The cut falls between kept characters, so the raw text before it decodes to the kept text
    // before it; redaction is given that raw text, as written.
    let written = raw
    let cut = ''
    if (this.early) {
      const start = this.redactor.cutStart(raw, kept)
      if (start < kept.text.length) {
        written = raw.slice(0, startOf(kept, start))
        cut = `[raw-output: cut: ${printed.length - bytesBefore(printed, written.length)} bytes]`
      }
    }
    // TODO(#765): every kept stderr line is checked, including those the cut below discards.
    const redacted = this.redactor.redactTraced(written)
    const lines = redacted.text + cut
    const count = byteCounter(printed)
    // The cut marker stands for everything after the redacted text.
    const withheld = await this.withheldLines(lines, slice, (at) =>
      at < lines.length ? count(redacted.rawStart(at)) : printed.length,
    )
    if (!withheld) {
      return undefined
    }
    const checked = edited(lines, withheld)
    if (storedTextBytes(checked) <= RAW_OUTPUT_LIMITS.stderrBytes) {
      return { text: checked, omitted: 0 }
    }
    const room = RAW_OUTPUT_LIMITS.stderrBytes - STDERR_MARKER_RESERVE_BYTES
    let tailStart = storedSuffixStart(checked, room)
    // The tail's first line may be cut short; checked again, it is dropped if it now matches.
    const newline = checked.indexOf('\n', tailStart)
    const firstEnd = newline === -1 ? checked.length : newline
    const first = checked.slice(tailStart, firstEnd)
    if (this.checkedLine(first) !== first) {
      tailStart = Math.min(firstEnd + 1, checked.length)
    }
    let omitted = printed.length
    if (tailStart < checked.length) {
      const rawStart = redacted.rawStart(editedFrom(withheld, tailStart))
      omitted = bytesBefore(printed, rawStart)
    }
    const marker = this.checkedLine(`[raw-output: ${omitted} bytes omitted]`)
    return { text: `${marker}\n${checked.slice(tailStart)}`, omitted }
  }
}

/**
 * One turn's hand-off point for its record, owned by the outermost caller in the process.
 * Finalization starts only when the caller takes the record, after it has settled the turn, and
 * `take` bounds the wait.
 */
/**
 * Where a sink's record comes from: the turn's own recorder in the process that ran the CLI, or
 * the checked trailer a VM hop received from the process that did.
 */
export interface RawOutputSource {
  readonly provider: RawOutputProvider
  /** The finished record, or undefined once it is lost; never rejects past `stop` or `cutoff`. */
  finalize(stop: AbortSignal, cutoff: RawOutputCutoff): Promise<RawOutputCaptureDto | undefined>
}

export class RawOutputSink {
  private recorder: RawOutputSource | undefined
  /** The CLI of the recorder collected, kept after `take` for the record's storage. */
  provider: RawOutputProvider | undefined
  /** Set by the first `take`: the sink hands over at most one record. */
  private taken = false
  private readonly stop = new AbortController()

  constructor(
    /** The capture cutoff, a `clock.now()` reading: the turn's deadline minus 2 s. */
    readonly cutoff: RawOutputCutoff,
  ) {}

  /** Aborts when the capture is discarded, as at the worker's shutdown. */
  get discarded(): AbortSignal {
    return this.stop.signal
  }

  /** Holds the turn's record source; nothing runs until `take`. */
  collect(recorder: RawOutputSource) {
    if (this.recorder || this.taken || this.stop.signal.aborted) {
      return
    }
    this.recorder = recorder
    this.provider = recorder.provider
  }

  /** The finished record, waiting at most `waitMs` and never past the cutoff. */
  async take(waitMs: number = RAW_OUTPUT_LIMITS.waitMs): Promise<RawOutputCaptureDto | undefined> {
    // A later take leaves the first one's wait alone.
    if (this.taken) {
      return undefined
    }
    this.taken = true
    const recorder = this.recorder
    this.recorder = undefined
    const limit = Math.min(waitMs, this.cutoff - clock.now())
    if (!recorder || limit <= 0 || this.stop.signal.aborted) {
      this.discard()
      return undefined
    }
    const pending = nextTask()
      .then(() => recorder.finalize(this.stop.signal, this.cutoff))
      .catch(() => undefined)
    const until = clock.now() + limit
    let cancelTimer: (() => void) | undefined
    let onDiscard: (() => void) | undefined
    // Ends the wait at the limit, or at once when the capture is discarded.
    const given = new Promise<undefined>((resolve) => {
      cancelTimer = clock.after(limit, () => resolve(undefined))
      onDiscard = () => resolve(undefined)
      this.stop.signal.addEventListener('abort', onDiscard, { once: true })
    })
    try {
      const record = await Promise.race([pending, given])
      // Finalization can hold the thread past the timer, so a record that wins the race after
      // the wait, the cutoff or a discard is still dropped.
      const late = clock.now() > until || clock.now() >= this.cutoff
      if (record === undefined || this.stop.signal.aborted || late) {
        this.discard()
        return undefined
      }
      return record
    } finally {
      cancelTimer?.()
      this.stop.signal.removeEventListener('abort', onDiscard!)
    }
  }

  /** Drops the capture, as on worker shutdown; the turn's latched result is unaffected. */
  discard() {
    this.recorder = undefined
    this.stop.abort()
  }
}
