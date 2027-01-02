import { mayReplace, sameSaved, valueStanding, type CaptureSnapshotDto } from '@invimport/contracts'
import { isLaterRead } from '#/capture/later-read'
import { withKeptReads } from '#/capture/kept-reads'
import { GONE } from '#/capture/replan'
import type { Replan } from '#/capture/types'
import type { HeldChange } from './kinds'
import type { SavedValue } from './saved-value'

/** Sends one save, and keeps its exact request and key until it knows how that ended. */
export interface Sender {
  /**
   * Gives the batch the save made, false when nothing was saved, and null when that isn't known.
   * The same change and revision again repeat the unanswered request. `replan` gives the change for
   * a batch that moved on.
   */
  send: (
    change: HeldChange,
    revision: string,
    replan: Replan,
  ) => Promise<CaptureSnapshotDto | false | null>
  /** Gives up the request it keeps, once a read has shown how it ended. */
  forget: () => void
}

/** How a value stands. `resting`: nothing unsaved here. `gone`: the batch has nowhere to save it. */
export type EditStanding = 'resting' | 'reading' | 'edited' | 'clash' | 'gone'

/** What a form draws of one value. */
export interface EditView<Value> {
  value: Value
  text: string
  /** What is saved, as last read, or as the form was last drawn once the batch has none. */
  saved: Value
  standing: EditStanding
  gone: boolean
  /** Its own save: on its way, or sent without an answer. */
  sending?: 'sending' | 'unknown'
  /** Its last save saved nothing, and nothing was loaded since. The page says why. */
  refused: boolean
  canSave: boolean
  /** How often its edit was dropped. A picker drawn anew for each forgets what it was reading. */
  drops: number
}

interface Edit {
  value: unknown
  /** The saved value it replaces, which this page showed or saved itself. */
  base: unknown
  /** What was typed, exactly, until the field is left. */
  text?: string
  /** False once the value is what is saved, while its field still shows what was typed. */
  open: boolean
  /** Its last save saved nothing. Goes with the edit, **Keep mine**, the next save, or a load. */
  refused?: boolean
  /** The records picked for it that are still being read. Only a read holding its token ends. */
  reads?: readonly number[]
  /** Open for those reads alone: the operator has changed nothing that isn't saved. */
  unchanged?: boolean
}

type Definition = Pick<SavedValue<unknown>, 'read' | 'text' | 'parse' | 'subject'>

interface Sent {
  key: string
  value: unknown
  change: HeldChange
  revision: string
  state: 'sending' | 'unknown'
  replan: Replan
  forget: () => void
}

/**
 * The unsaved edits of one batch's page, each with the saved value it replaces. It outlives every
 * form that draws it, so drawing a form again loses nothing. See "Who owns an edit" in
 * `frontend/ARCHITECTURE.md`.
 */
export function createEdits() {
  const edits = new Map<string, Edit>()
  const drops = new Map<string, number>()
  const definitions = new Map<string, Definition>()
  const listeners = new Set<() => void>()
  /** The field with the cursor in it, from the focus or a key until it is left. */
  let using: string | undefined
  let latest: CaptureSnapshotDto | undefined
  let sent: Sent | undefined
  /** Ends when the running save is answered. */
  let running: Promise<unknown> = Promise.resolve()
  let tokens = 0
  let version = 0

  function changed() {
    version += 1
    listeners.forEach((tell) => tell())
  }

  /** What is saved for what `value` is about, which is the edit's own unless given. */
  const savedOf = (key: string, value = edits.get(key)?.value) =>
    latest ? definitions.get(key)?.read(latest, value) : undefined

  const sameSubject = (key: string, left: unknown, right: unknown) => {
    const subject = definitions.get(key)?.subject
    return !subject || subject(left) === subject(right)
  }

  function release(key: string) {
    if (using === key) {
      using = undefined
    }
  }

  function drop(key: string) {
    edits.delete(key)
    drops.set(key, (drops.get(key) ?? 0) + 1)
  }

  const inFlight = (key: string) => sent?.key === key

  function put(key: string, edit: Edit | undefined) {
    if (edit) {
      edits.set(key, edit)
    } else {
      edits.delete(key)
    }
  }

  /** The one rule: an edit is open until its value is what is saved, and no save of it waits. */
  function settle(key: string) {
    const edit = edits.get(key)
    const saved = savedOf(key)
    if (!edit || saved === undefined) {
      return
    }
    if (!edit.open) {
      follow(key, edit, saved)
      return
    }
    const agreed = sameSaved(edit.value, saved)
    // What this page sent is its own, before its answer too, so nobody is asked about it.
    const own = sent?.key === key && sameSaved(sent.value, saved)
    const base = own || agreed ? saved : edit.base
    put(key, !agreed || inFlight(key) ? { ...edit, base } : finished(key, { ...edit, base }))
  }

  /** A finished edit whose field still shows it, after a read. */
  function follow(key: string, edit: Edit, saved: unknown) {
    const gone = !sameSubject(key, edit.value, saved)
    // What the form is about was removed elsewhere, so what it holds is the operator's to save.
    put(key, gone ? { ...reopened(key, edit, edit.value), open: true } : { ...edit, value: saved })
  }

  /** A finished edit taken up again over `saved`, with any text its field still shows. */
  function reopened(key: string, edit: Edit, saved: unknown): Edit {
    const value = edit.text === undefined ? saved : definitions.get(key)!.parse(edit.text, saved)
    return { ...edit, value, base: saved }
  }

  /**
   * An edit whose value is saved. It stays, holding nothing unsaved, while its field shows typed
   * text in a way of its own, such as with a space after it. A form that chooses what it is about
   * starts again empty, but never while its field is in use. An edit with a record still being
   * read stays too, and goes with that read unless it is changed again.
   */
  function finished(key: string, edit: Edit): Edit | undefined {
    if (edit.reads) {
      return { ...edit, unchanged: true }
    }
    const definition = definitions.get(key)
    const ownText = edit.text !== undefined && edit.text !== definition?.text(edit.value)
    const stays = definition?.subject ? using === key : ownText
    return stays
      ? { ...edit, open: false, refused: false, text: ownText ? edit.text : undefined }
      : undefined
  }

  /** The save is known to have landed, whatever was saved since. */
  function landed({ key, value }: Sent) {
    sent = undefined
    const edit = edits.get(key)
    if (!edit) {
      return
    }
    const next = { ...edit, base: sameSubject(key, edit.value, value) ? value : edit.base }
    put(key, sameSaved(edit.value, value) ? finished(key, next) : { ...next, open: true })
  }

  /** The save saved nothing, or nobody waits for its answer any more. */
  function givenUp({ key, value }: Sent) {
    sent = undefined
    const edit = edits.get(key)
    // A read showed it saved meanwhile, and a later one that it changed again.
    if (edit && sameSaved(edit.base, value) && sameSaved(edit.value, value)) {
      put(key, finished(key, edit))
    }
    settle(key)
  }

  /** Whether a later read shows what was sent, which answers a save whose own answer was lost. */
  function seen({ key, value, revision }: Sent) {
    const saved = savedOf(key, value)
    return (
      saved !== undefined && BigInt(latest!.revision) > BigInt(revision) && sameSaved(saved, value)
    )
  }

  function take(batch: CaptureSnapshotDto) {
    if (latest && !isLaterRead(batch, latest)) {
      return false
    }
    latest = withKeptReads(batch, latest)
    edits.forEach((_, key) => settle(key))
    if (sent?.state === 'unknown' && seen(sent)) {
      sent.forget()
      landed(sent)
      edits.forEach((_, key) => settle(key))
    }
    return true
  }

  /** The edit a change or a pick goes into: the one there is, or one made over what is shown. */
  function started<Value>(definition: SavedValue<Value>, shown: Value): Edit {
    definitions.set(definition.key, definition as unknown as Definition)
    const edit = edits.get(definition.key)
    if (!edit) {
      return { value: shown, base: shown, open: false }
    }
    if (edit.open) {
      return edit
    }
    // A field that still shows typed text shows the rest of its value as it is saved now.
    return reopened(definition.key, edit, shown)
  }

  function markRefused(key: string, refused: boolean) {
    const edit = edits.get(key)
    if (edit?.open) {
      edits.set(key, { ...edit, refused })
    }
  }

  function deliver(sender: Sender) {
    const delivery = sendWaiting(sender)
    running = delivery
    return delivery
  }

  async function sendWaiting(sender: Sender) {
    const save = sent!
    save.state = 'sending'
    markRefused(save.key, false)
    changed()
    const outcome = await sender.send(save.change, save.revision, save.replan)
    if (outcome === null) {
      save.state = 'unknown'
      if (seen(save)) {
        save.forget()
        landed(save)
      }
    } else if (outcome) {
      take(outcome)
      landed(save)
    } else {
      givenUp(save)
    }
    settle(save.key)
    if (outcome === false) {
      markRefused(save.key, true)
    }
    changed()
    return outcome
  }

  return {
    subscribe(tell: () => void) {
      listeners.add(tell)
      return () => void listeners.delete(tell)
    },
    version: () => version,
    latest: () => latest,

    /** Whether the value has anything not saved yet: an edit, a pick being read or a waiting save. */
    unsaved: (key: string) => edits.get(key)?.open === true,

    /** What a form draws. `shown` is what it was given to draw until the batch is read. */
    look<Value>(definition: SavedValue<Value>, shown: Value): EditView<Value> {
      const { key } = definition
      const edit = edits.get(key)
      const read = latest && definition.read(latest, edit?.value as Value | undefined)
      const gone = latest !== undefined && read === undefined
      const saved = read === undefined ? shown : read
      const value = edit?.open ? (edit.value as Value) : saved
      let standing: EditStanding = 'resting'
      if (gone) {
        standing = 'gone'
      } else if (edit?.reads) {
        standing = 'reading'
      } else if (edit?.open) {
        // Open, so a value put back over a newer one is asked about and doesn't follow it.
        const held = { base: edit.base, value: edit.value }
        standing = valueStanding(held, saved, { pending: true }) === 'clash' ? 'clash' : 'edited'
      }
      return {
        value,
        text: edit?.text ?? definition.text(value),
        saved,
        standing,
        gone,
        refused: edit?.open === true && edit.refused === true,
        ...(sent?.key === key ? { sending: sent.state } : {}),
        canSave: standing === 'edited' && sent === undefined && latest !== undefined,
        drops: drops.get(key) ?? 0,
      }
    },

    /** One key typed. The field shows `text` whatever it stands for. */
    type<Value>(definition: SavedValue<Value>, text: string, shown: Value) {
      using = definition.key
      const edit = started(definition, shown)
      // Text put back as a saved value is shown stands for that value, however it would be parsed.
      const parsed = definition.parse(text, edit.value as Value)
      const known = ([savedOf(definition.key), edit.base] as (Value | undefined)[]).find(
        (value) =>
          value !== undefined &&
          definition.text(value) === text &&
          sameSaved(definition.parse(text, value), parsed),
      )
      const value = known === undefined ? parsed : known
      put(definition.key, { ...edit, value, text, open: true, unchanged: false })
      settle(definition.key)
      changed()
    },

    /**
     * Something was chosen. `next` gives the value from the one there is at that moment, so two
     * choices made before the form is drawn again both count. `over` is what it replaces, where
     * that isn't what the edit began from.
     */
    change<Value>(
      definition: SavedValue<Value>,
      next: (value: Value) => Value,
      shown: Value,
      over?: Value,
    ) {
      const edit = started(definition, shown)
      const value = next(edit.value as Value)
      const { text } = edit
      const keepsText = text !== undefined && sameSaved(definition.parse(text, value), value)
      put(definition.key, {
        ...edit,
        value,
        base: over === undefined ? edit.base : over,
        text: keepsText ? text : undefined,
        open: true,
        unchanged: false,
      })
      settle(definition.key)
      changed()
    },

    /** The cursor is in the field, which is then in use until it is left. */
    enter(key: string) {
      using = key
    },

    /**
     * Another window took the focus. The field is no longer in use, but what is typed next joins
     * on, so text not saved yet stays as it was typed.
     */
    away(key: string) {
      release(key)
      if (edits.get(key)?.open === false && definitions.get(key)?.subject) {
        edits.delete(key)
        changed()
      }
    },

    /** The field was left, so it shows its value as it is saved. */
    leave(key: string) {
      release(key)
      const edit = edits.get(key)
      if (edit && (!edit.open || edit.text !== undefined)) {
        put(key, edit.open ? { ...edit, text: undefined } : undefined)
        changed()
      }
    },

    /** A record was picked that has to be read first. Gives the token its read ends with. */
    pick<Value>(definition: SavedValue<Value>, shown: Value) {
      const edit = started(definition, shown)
      const token = (tokens += 1)
      const reads = [...(edit.reads ?? []), token]
      put(definition.key, {
        ...edit,
        open: true,
        reads,
        unchanged: edit.open ? edit.unchanged : true,
      })
      changed()
      return token
    },

    /** That read ended. What it gave was a `change`; without one, nothing was picked. */
    picked(key: string, token: number) {
      const edit = edits.get(key)
      if (!edit?.reads) {
        return
      }
      const left = edit.reads.filter((read) => read !== token)
      if (left.length > 0) {
        put(key, { ...edit, reads: left })
      } else if (edit.unchanged) {
        // Its field may still show text typed in a way of its own.
        put(key, finished(key, { ...edit, reads: undefined }))
      } else {
        put(key, { ...edit, reads: undefined })
      }
      settle(key)
      changed()
    },

    /** The operator's value may replace the newer one they were shown, and no other. */
    keepMine<Value>(definition: SavedValue<Value>) {
      const { key } = definition
      const edit = edits.get(key)
      const saved = savedOf(key)
      if (edit?.open && saved !== undefined && !inFlight(key)) {
        put(key, { ...edit, base: saved, refused: false })
        changed()
      }
    },

    /** Drops an edit. One whose save has no answer stays, or that answer would surprise. */
    discard(key: string) {
      if (edits.has(key) && !inFlight(key)) {
        drop(key)
        changed()
      }
    },

    /** Drops every edit but one whose save waits. */
    clear() {
      for (const key of [...edits.keys()].filter((held) => !inFlight(held))) {
        drop(key)
      }
      changed()
    },

    /**
     * Before unsaved work is dropped: waits for the running save, and has `load` read how one
     * without an answer ended. False when it couldn't, and then nothing may be dropped.
     */
    async settled(load: () => Promise<boolean>) {
      await running
      return sent === undefined || load()
    },

    async save<Value>(definition: SavedValue<Value>, sender: Sender) {
      const { key } = definition
      const { canSave, value, saved } = this.look(definition, undefined as Value)
      if (!canSave || !latest) {
        return false
      }

      // Compared with what this save was made over. The edit may have been typed on since.
      const replan: Replan = (batch) => {
        take(batch)
        const now = definition.read(latest!, value)
        changed()
        if (now === undefined) {
          return { problem: GONE }
        }
        return mayReplace(now, { base: saved, value })
          ? { change: definition.change(value, now, latest!) }
          : { problem: `${definition.label} changed. Choose which value to keep.` }
      }

      const { revision } = latest
      const change = definition.change(value, saved, latest)
      sent = { key, value, change, revision, state: 'sending', replan, forget: sender.forget }
      return deliver(sender)
    },

    /** Sends the unanswered save again, exactly as it was. */
    async again(sender: Sender) {
      return sent?.state === 'unknown' ? deliver(sender) : false
    },

    /** Takes a read of the batch, if it is later than what the page has. */
    read(batch: CaptureSnapshotDto) {
      if (take(batch)) {
        changed()
      }
    },

    /** The operator loaded the saved values, which gives up a save without an answer. */
    loaded(batch: CaptureSnapshotDto) {
      take(batch)
      if (sent?.state === 'unknown') {
        givenUp(sent)
      }
      edits.forEach((_, key) => markRefused(key, false))
      changed()
    },
  }
}

export type Edits = ReturnType<typeof createEdits>
