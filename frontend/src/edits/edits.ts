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
  /** The pick being read. Only the read holding this token may end it. */
  pick?: { token: number; before: Edit | undefined }
}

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
  const definitions = new Map<string, Pick<SavedValue<unknown>, 'read' | 'text'>>()
  const listeners = new Set<() => void>()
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

  const savedOf = (key: string) => (latest ? definitions.get(key)?.read(latest) : undefined)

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
    if (!edit?.open || saved === undefined) {
      return
    }
    const agreed = sameSaved(edit.value, saved)
    // What this page sent is its own, before its answer too, so nobody is asked about it.
    const own = sent?.key === key && sameSaved(sent.value, saved)
    const base = own || agreed ? saved : edit.base
    put(key, !agreed || inFlight(key) ? { ...edit, base } : finished(key, { ...edit, base }))
  }

  /**
   * An edit whose value is saved. It stays, holding nothing unsaved, while its field shows typed
   * text in a way of its own, such as with a space after it. A pick being read stays too, but has
   * no edit to go back to.
   */
  function finished(key: string, edit: Edit): Edit | undefined {
    if (edit.pick) {
      return { ...edit, pick: { ...edit.pick, before: undefined } }
    }
    const asSaved = edit.text === undefined || edit.text === definitions.get(key)?.text(edit.value)
    return asSaved ? undefined : { ...edit, open: false, refused: false }
  }

  /** The save is known to have landed, whatever was saved since. */
  function landed({ key, value }: Sent) {
    sent = undefined
    const edit = edits.get(key)
    if (!edit) {
      return
    }
    const next = { ...edit, base: value }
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
    const saved = savedOf(key)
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
  const started = <Value>(definition: SavedValue<Value>, shown: Value): Edit => {
    definitions.set(definition.key, {
      read: definition.read,
      text: (value) => definition.text(value as Value),
    })
    return edits.get(definition.key) ?? { value: shown, base: shown, open: false }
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
      const read = latest && definition.read(latest)
      const gone = latest !== undefined && read === undefined
      const saved = read === undefined ? shown : read
      const value = edit?.open ? (edit.value as Value) : saved
      let standing: EditStanding = 'resting'
      if (gone) {
        standing = 'gone'
      } else if (edit?.pick) {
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
      }
    },

    /** One key typed. The field shows `text` whatever it stands for. */
    type<Value>(definition: SavedValue<Value>, text: string, shown: Value) {
      const edit = started(definition, shown)
      // Text put back as a saved value is shown stands for that value, however it would be parsed.
      const known = [savedOf(definition.key), edit.base].find(
        (value) => value !== undefined && definition.text(value as Value) === text,
      )
      const value = known === undefined ? definition.parse(text) : known
      put(definition.key, { value, base: edit.base, text, open: true, refused: edit.refused })
      settle(definition.key)
      changed()
    },

    /** The field was left, so it shows its value as it is saved. */
    leave(key: string) {
      const edit = edits.get(key)
      if (edit?.text !== undefined) {
        put(key, edit.open ? { ...edit, text: undefined } : undefined)
        changed()
      }
    },

    /** A record was picked that has to be read first. Gives the token its read ends with. */
    pick<Value>(definition: SavedValue<Value>, shown: Value) {
      const edit = started(definition, shown)
      const token = (tokens += 1)
      const before = edit.pick ? edit.pick.before : edits.get(definition.key)
      put(definition.key, { ...edit, open: true, pick: { token, before } })
      changed()
      return token
    },

    /** That read ended: with the value picked, or undefined when it failed. */
    picked<Value>({ key }: SavedValue<Value>, token: number, value: Value | undefined) {
      const edit = edits.get(key)
      if (edit?.pick?.token !== token) {
        return
      }
      const { before } = edit.pick
      if (value !== undefined) {
        put(key, { value, base: edit.base, open: true })
      } else {
        // Its field may have been left since, so what it shows is as it is now.
        const { base, refused, text } = edit
        const held = before && (before.open || text !== undefined)
        put(key, held ? { ...before, base, refused, text } : undefined)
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
        edits.delete(key)
        changed()
      }
    },

    /** Drops every edit but one whose save waits. */
    clear() {
      for (const key of [...edits.keys()].filter((held) => !inFlight(held))) {
        edits.delete(key)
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
        const now = savedOf(key) as Value | undefined
        changed()
        if (now === undefined) {
          return { problem: GONE }
        }
        return mayReplace(now, { base: saved, value })
          ? { change: definition.change(value, now) }
          : { problem: `${definition.label} changed. Choose which value to keep.` }
      }

      const { revision } = latest
      const change = definition.change(value, saved)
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
