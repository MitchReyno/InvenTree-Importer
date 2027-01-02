import { mayReplace, sameSaved, type CaptureSnapshotDto } from '@invimport/contracts'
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

/** What is worked out from these, such as whether it is unsaved, is never kept. */
interface Edit {
  /** The saved value its field last showed, or this page saved itself. A save replaces no other. */
  base: unknown
  /** The batch's revision `base` was saved at, so an older answer can't bring back an older base. */
  at: bigint
  /** What the operator chose. Absent while the edit only waits for a record being read. */
  chosen?: { value: unknown; text?: string }
  /** The records picked for it that are still being read. A result is taken only with its token. */
  reads: readonly number[]
  /** Its last save saved nothing. Goes with the edit, **Keep mine**, the next save, or a load. */
  refused?: boolean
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

  const revision = () => BigInt(latest?.revision ?? 0)

  const inFlight = (key: string) => sent?.key === key

  /** What its field shows: a record being read changes nothing until it is read. */
  const valueOf = ({ chosen, base }: Edit) => (chosen ? chosen.value : base)

  /** Whether its value, or a save of it on its way, could still change what is saved. */
  function differs(key: string, edit: Edit) {
    const saved = savedOf(key)
    return inFlight(key) || saved === undefined || !sameSaved(valueOf(edit), saved)
  }

  /** Whether the edit holds anything not saved yet, a record being read included. */
  function isUnsaved(key: string) {
    const edit = edits.get(key)
    return edit !== undefined && (edit.reads.length > 0 || differs(key, edit))
  }

  /** Whether its field shows the value as it was typed and not as it is saved, such as with a space. */
  const typedItsWay = (key: string, { value, text }: { value: unknown; text?: string }) =>
    text !== undefined && text !== definitions.get(key)?.text(value)

  /** The operator's value is saved, so the edit ends, but for typed text and records being read. */
  function finish(key: string, edit: Edit) {
    const { chosen, reads } = edit
    const stays = chosen && typedItsWay(key, chosen) ? chosen : undefined
    if (stays || reads.length > 0) {
      edits.set(key, { ...edit, chosen: stays, refused: false })
    } else {
      edits.delete(key)
    }
  }

  /** Run after every event: what is saved becomes the base once it is the operator's own value. */
  function settle(key: string) {
    const edit = edits.get(key)
    const saved = savedOf(key)
    if (edit && !edit.chosen) {
      finish(key, edit)
      return
    }
    if (!edit || saved === undefined) {
      return
    }
    const agreed = sameSaved(valueOf(edit), saved)
    // What this page sent is its own, before its answer too, so nobody is asked about it.
    const own = inFlight(key) && sameSaved(sent!.value, saved)
    const next = agreed || own ? { ...edit, base: saved, at: revision() } : edit
    if (agreed && !inFlight(key)) {
      finish(key, next)
    } else {
      edits.set(key, next)
    }
  }

  /**
   * The save ended. `landed` is the revision it was saved at, where its answer says so. Whatever
   * was saved since, an edit that still holds what was sent is over.
   */
  function answered({ key, value }: Sent, landed?: bigint) {
    sent = undefined
    const edit = edits.get(key)
    if (!edit) {
      return
    }
    const next =
      landed !== undefined && landed > edit.at ? { ...edit, base: value, at: landed } : edit
    edits.set(key, next)
    const wasSaved = landed !== undefined || sameSaved(next.base, value)
    if (wasSaved && sameSaved(valueOf(next), value)) {
      finish(key, next)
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
    const held = [...edits].map(([key, edit]) => ({ key, edit, done: !differs(key, edit) }))
    latest = withKeptReads(batch, latest)
    for (const { key, edit, done } of held) {
      // Its field goes with the record, and what it showed was saved.
      if (done && savedOf(key) === undefined) {
        edits.set(key, { ...edit, chosen: undefined })
      }
      settle(key)
    }
    if (sent?.state === 'unknown' && seen(sent)) {
      sent.forget()
      answered(sent)
    }
    return true
  }

  /** The edit a change or a pick goes into: the one there is, or one made over what is shown. */
  function started<Value>(definition: SavedValue<Value>, shown: Value): Edit {
    definitions.set(definition.key, {
      read: definition.read,
      text: (value) => definition.text(value as Value),
    })
    return edits.get(definition.key) ?? { base: shown, at: revision(), reads: [] }
  }

  function markRefused(key: string, refused: boolean) {
    const edit = edits.get(key)
    if (edit) {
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
        answered(save)
      }
    } else if (outcome) {
      take(outcome)
      answered(save, BigInt(outcome.revision))
    } else {
      answered(save)
      if (isUnsaved(save.key)) {
        markRefused(save.key, true)
      }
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
    unsaved: isUnsaved,

    /** What a form draws. `shown` is what it was given to draw until the batch is read. */
    look<Value>(definition: SavedValue<Value>, shown: Value): EditView<Value> {
      const { key } = definition
      const edit = edits.get(key)
      const read = latest && definition.read(latest)
      const gone = latest !== undefined && read === undefined
      const saved = read === undefined ? shown : read
      const value = edit ? (valueOf(edit) as Value) : saved
      const unsaved = isUnsaved(key)
      let standing: EditStanding = 'resting'
      if (gone) {
        standing = 'gone'
      } else if (edit && edit.reads.length > 0) {
        standing = 'reading'
      } else if (edit && unsaved) {
        // A value put back over a newer one is asked about, and doesn't follow it.
        standing = mayReplace(saved, { base: edit.base as Value, value }) ? 'edited' : 'clash'
      }
      return {
        value,
        text: edit?.chosen?.text ?? definition.text(value),
        saved,
        standing,
        gone,
        refused: unsaved && edit?.refused === true,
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
      edits.set(definition.key, { ...edit, chosen: { value, text } })
      settle(definition.key)
      changed()
    },

    /** The field was left, so it shows its value as it is saved. */
    leave(key: string) {
      const edit = edits.get(key)
      if (edit?.chosen?.text !== undefined) {
        edits.set(key, { ...edit, chosen: { value: edit.chosen.value } })
        settle(key)
        changed()
      }
    },

    /** A record was picked that has to be read first. Gives the token its read ends with. */
    pick<Value>(definition: SavedValue<Value>, shown: Value) {
      const edit = started(definition, shown)
      const token = (tokens += 1)
      edits.set(definition.key, { ...edit, reads: [...edit.reads, token] })
      changed()
      return token
    },

    /**
     * That read ended. `next` gives the value from the one there is by then, and is left out when
     * the read failed or was cancelled. A read whose edit was dropped gives nothing.
     */
    picked<Value>({ key }: SavedValue<Value>, token: number, next?: (value: Value) => Value) {
      const edit = edits.get(key)
      if (!edit?.reads.includes(token)) {
        return
      }
      const reads = edit.reads.filter((read) => read !== token)
      const chosen = next ? { value: next(valueOf(edit) as Value) } : edit.chosen
      edits.set(key, { ...edit, reads, chosen })
      settle(key)
      changed()
    },

    /** The operator's value may replace the newer one they were shown, and no other. */
    keepMine<Value>(definition: SavedValue<Value>) {
      const { key } = definition
      const edit = edits.get(key)
      const saved = savedOf(key)
      if (edit && saved !== undefined && !inFlight(key)) {
        edits.set(key, { ...edit, base: saved, at: revision(), refused: false })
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

      const change = definition.change(value, saved)
      sent = {
        key,
        value,
        change,
        revision: latest.revision,
        state: 'sending',
        replan,
        forget: sender.forget,
      }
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
        answered(sent)
      }
      edits.forEach((_, key) => markRefused(key, false))
      changed()
    },
  }
}

export type Edits = ReturnType<typeof createEdits>
