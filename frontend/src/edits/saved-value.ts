import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { HeldChange } from './kinds'

/** One saved value of one subject: where it is read, and how it is typed and sent. */
export interface SavedValue<Value> {
  /** The value and its subject, such as one Part's name. Two forms with one key share an edit. */
  key: string
  /** What it is to the operator, such as "Name". */
  label: string
  /**
   * What is saved; undefined once the batch has nothing to save it on. `held` is the unsaved value,
   * for one whose form also chooses what it is about.
   */
  read: (batch: CaptureSnapshotDto, held?: Value) => Value | undefined
  /** What a value is about, where the form chooses that too, such as a new parameter's template. */
  subject?: (value: Value) => string
  /** The value as its field shows it, or the part of it that is typed. */
  text: (value: Value) => string
  /** `over` with what the typed text stands for, as the server would store it. */
  parse: (text: string, over: Value) => Value
  /**
   * The save of `value` over `base`, which the server compares with what is saved. `batch` gives
   * what the save has to name and nobody chose.
   */
  change: (value: Value, base: Value, batch: CaptureSnapshotDto) => HeldChange
}
