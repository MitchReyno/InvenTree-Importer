import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { HeldChange } from './kinds'

/** One saved value of one subject: where it is read, and how it is typed and sent. */
export interface SavedValue<Value> {
  /** The value and its subject, such as one Part's name. Two forms with one key share an edit. */
  key: string
  /** What it is to the operator, such as "Name". */
  label: string
  /** What is saved; undefined once the batch has nothing to save it on. */
  read: (batch: CaptureSnapshotDto) => Value | undefined
  /** The value as its field shows it. */
  text: (value: Value) => string
  /** The value that typed text stands for, as the server would store it. */
  parse: (text: string) => Value
  /** The save of `value` over `base`, which the server compares with what is saved. */
  change: (value: Value, base: Value) => HeldChange
}
