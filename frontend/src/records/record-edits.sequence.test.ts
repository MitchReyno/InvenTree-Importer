import {
  RecordEditError,
  applyRecordChange,
  sameValue,
  validate,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type RecordChangeDto,
} from '@invimport/contracts'
import { executedTuples, runs } from '@invimport/test-kit'
import { describe, expect, it } from 'vitest'
import { batch as fixture, partA } from '#/test/records-stage'
import {
  editFieldDraft,
  keepFieldDraft,
  savedUnseen,
  settleDraft,
  type FieldDraft,
} from './field-draft'

type Value = string | null | string[]
type Operation = RecordChangeDto['operation']

function generator(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const pick = <T>(random: () => number, items: readonly T[]) =>
  items[Math.floor(random() * items.length)]

const change = (target: RecordChangeDto['target'], operation: Operation): RecordChangeDto => ({
  kind: 'record',
  target,
  operation,
})

const PART = { kind: 'part', part_subject_id: partA } as const

/** Each field two tabs edit: how it is read, what is typed in it, and the edit that saves it. */
const FIELDS: Record<
  string,
  {
    read: (spec: CapturePartSpecDto) => Value
    typed: Value[]
    edit: (value: Value, base: Value, spec: CapturePartSpecDto) => RecordChangeDto
  }
> = {
  name: {
    read: (spec) => spec.name,
    typed: ['Resistor', 'Carbon resistor', 'Film resistor', 'Metal film resistor'],
    edit: (value, base) =>
      change(PART, { op: 'set_name', value: value as string, base: base as string }),
  },
  description: {
    read: (spec) => spec.description ?? null,
    typed: ['Axial', '1/4 W', 'Axial, 1/4 W', null],
    edit: (value, base) =>
      change(PART, {
        op: 'set_description',
        value: value as string | null,
        base: base as string | null,
      }),
  },
  tags: {
    read: (spec) => spec.tags,
    typed: [['SMD'], ['THT'], ['THT', 'Bin 4'], []],
    edit: (value, base) =>
      change(PART, { op: 'set_tags', tags: value as string[], base: base as string[] }),
  },
  parameter: {
    read: (spec) => spec.parameters[0].value,
    typed: ['Carbon', 'Metal film', 'Thick film', 'Wirewound'],
    edit: (value, base, { parameters: [parameter] }) =>
      change(
        { kind: 'parameter', part_subject_id: partA, template_pk: '201' },
        {
          op: 'set_parameter',
          ...parameter,
          value: value as string,
          base: { ...parameter, value: base as string },
        },
      ),
  },
  sku: {
    read: (spec) => spec.supplier!.sku,
    typed: ['S-47', 'S-48', 'S-49', 'S-50'],
    edit: (value, base, { supplier }) => {
      const { company } = supplier!
      return change(
        { kind: 'supplier_part', part_subject_id: partA },
        {
          op: 'set_sku',
          company,
          sku: value as string,
          base: { company, sku: base as string },
        },
      )
    },
  },
}
const NAMES = Object.keys(FIELDS)

const specOf = (batch: CaptureSnapshotDto) => {
  const { choice } = batch.parts.find((part) => part.id === partA)!
  if (choice.mode !== 'create') {
    throw new Error('The Part has no spec')
  }
  return choice.spec
}

type Answer = { ok: true; batch: CaptureSnapshotDto } | { ok: false; code: string }

/**
 * The intake server's record edits. Its command answers a repeated key from the retained response
 * before anything is checked, and retains accepted commands only, as a refusal rolls back
 * (intake-server/src/db/authority.ts `idempotent`). It then refuses an edit made at another
 * revision (intake-server/src/capture/capture.service.ts `lockCaptureForEdit`), applies the edit
 * with `applyRecordChange`, and every accepted edit makes the next revision.
 */
class Server {
  batch = structuredClone(fixture)
  private readonly retained = new Map<string, Answer>()

  edit(expected_revision: string, key: string, edit: RecordChangeDto): Answer {
    const prior = this.retained.get(key)
    if (prior) {
      return prior
    }
    validate('CaptureEdit', { expected_revision, change: edit })
    if (expected_revision !== this.batch.revision) {
      return { ok: false, code: 'revision_conflict' }
    }
    try {
      const { specs } = applyRecordChange(this.batch, edit)
      this.batch = {
        ...this.batch,
        revision: String(Number(this.batch.revision) + 1),
        parts: this.batch.parts.map((part) =>
          specs.has(part.id)
            ? { ...part, choice: { mode: 'create', spec: specs.get(part.id)! } }
            : part,
        ),
      } as CaptureSnapshotDto
    } catch (error) {
      if (error instanceof RecordEditError) {
        return { ok: false, code: error.code }
      }
      throw error
    }
    const answer: Answer = { ok: true, batch: this.batch }
    this.retained.set(key, answer)
    return answer
  }
}

type Sent = { field: string; value: Value; revision: string; key: string; edit: RecordChangeDto }

/** One tab: what it last read, its drafts, and what its operator has seen each field hold. */
interface Tab {
  view: CaptureSnapshotDto
  drafts: Record<string, FieldDraft<Value> | null>
  seen: Record<string, Value[]>
  /** The one save whose answer was lost; the app sends nothing else until it is settled. */
  lost: Sent | null
  /** The value the operator last saved over, which Undo puts back. */
  undo: { field: string; value: Value } | null
}

function run(seed: number, steps: number) {
  const random = generator(seed)
  const server = new Server()

  const newTab = (): Tab => ({ view: server.batch, drafts: {}, seen: {}, lost: null, undo: null })

  const tabs = [newTab(), newTab()]
  // What the agents propose; Records offers each as an edit until someone confirms it.
  const proposals: Record<string, Value> = {}
  const trace: string[] = []
  const counts = {
    accepted: 0,
    held: 0,
    kept: 0,
    taken: 0,
    undone: 0,
    replayed: 0,
    ownLostSave: 0,
    confirmed: 0,
    refusedByRevision: 0,
    refusedByBase: 0,
  }
  let keys = 0

  const saved = (tab: Tab, field: string) => FIELDS[field].read(specOf(tab.view))

  const stored = (field: string) => FIELDS[field].read(specOf(server.batch))

  /** What the tab shows once it holds a new read: a field with no draft shows the saved value. */
  function render(tab: Tab) {
    for (const field of NAMES) {
      const now = saved(tab, field)
      const before = tab.drafts[field] ?? null
      tab.drafts[field] = settleDraft(before, now)
      if (!tab.drafts[field]) {
        tab.seen[field] = [now]
      } else if (before && !sameValue(before.base, now) && !savedUnseen(tab.drafts[field], now)) {
        counts.ownLostSave += 1
      }
    }
  }

  function read(tab: Tab) {
    tab.view = server.batch
    render(tab)
  }

  /**
   * Sends an edit and checks what it did: only the field it names may change, and only from a
   * value `seen` holds.
   */
  function write(sent: Sent, seen: readonly Value[]) {
    const before = Object.fromEntries(NAMES.map((field) => [field, stored(field)]))
    const { revision } = server.batch
    const answer = server.edit(sent.revision, sent.key, sent.edit)
    for (const field of NAMES) {
      const after = stored(field)
      if (sameValue(before[field], after)) {
        continue
      }
      expect(field, 'another field changed').toBe(sent.field)
      expect(after).toEqual(sent.value)
      expect(
        seen.some((value) => sameValue(value, before[field])),
        `${field} ${JSON.stringify(before[field])} was replaced unseen`,
      ).toBe(true)
    }
    if (!answer.ok) {
      expect(server.batch.revision).toBe(revision)
      counts.refusedByRevision += answer.code === 'revision_conflict' ? 1 : 0
      counts.refusedByBase += answer.code === 'record_field_changed' ? 1 : 0
    }
    trace.push(`  ${answer.ok ? 'ok' : answer.code}`)
    return answer
  }

  const request = (tab: Tab, field: string, value: Value, base: Value): Sent => {
    keys += 1
    return {
      field,
      value,
      revision: tab.view.revision,
      key: `key-${keys}`,
      edit: FIELDS[field].edit(value, base, specOf(tab.view)),
    }
  }

  function accept(tab: Tab, sent: Sent, answer: Extract<Answer, { ok: true }>, over: Value) {
    const draft = tab.drafts[sent.field]
    tab.drafts[sent.field] = draft && {
      ...draft,
      value: sent.value,
      acceptedOver: { saved: over },
    }
    tab.undo = { field: sent.field, value: over }
    tab.view = answer.batch
    render(tab)
    counts.accepted += 1
  }

  const type = (tab: Tab, field: string, value: Value) => {
    tab.drafts[field] = editFieldDraft(tab.drafts[field], value, saved(tab, field))
    render(tab)
  }

  const events = {
    read(tab: Tab) {
      // A reload gives a lost save up; the operator usually retries it first.
      if (tab.lost && random() < 0.7) {
        return
      }
      tab.lost = null
      read(tab)
    },
    type(tab: Tab) {
      const field = pick(random, NAMES)
      const value = pick(random, FIELDS[field].typed)
      trace.push(`  ${field}=${JSON.stringify(value)}`)
      type(tab, field, value)
    },
    undo(tab: Tab) {
      if (tab.undo) {
        counts.undone += 1
        type(tab, tab.undo.field, tab.undo.value)
      }
    },
    resolve(tab: Tab) {
      const field = NAMES.find((name) => savedUnseen(tab.drafts[name], saved(tab, name)))
      if (!field) {
        return
      }
      // Either way the operator has now been shown the value that changed.
      if (random() < 0.6) {
        tab.drafts[field] = keepFieldDraft(tab.drafts[field], saved(tab, field))
        tab.seen[field] = [saved(tab, field)]
        counts.kept += 1
      } else {
        tab.drafts[field] = null
        counts.taken += 1
      }
      render(tab)
    },
    save(tab: Tab) {
      const dirty = NAMES.filter((name) => tab.drafts[name] && !tab.drafts[name].acceptedOver)
      if (tab.lost || !dirty.length) {
        return
      }
      const field = pick(random, dirty)
      const draft = tab.drafts[field]!
      const over = saved(tab, field)
      if (savedUnseen(draft, over)) {
        counts.held += 1
        return
      }
      const sent = request(tab, field, draft.value, over)
      tab.drafts[field] = { ...draft, sent: draft.value }
      // A value the operator sent is their own, so finding it saved is no surprise to them.
      tab.seen[field] = [...tab.seen[field], sent.value]
      if (random() < 0.4) {
        between()
      }
      const roll = random()
      if (roll < 0.15) {
        trace.push('  never arrived')
        tab.lost = sent
        return
      }
      const answer = write(sent, tab.seen[field])
      if (roll < 0.35) {
        trace.push('  answer lost')
        tab.lost = sent
      } else if (answer.ok) {
        accept(tab, sent, answer, over)
      }
    },
    retry(tab: Tab) {
      const { lost } = tab
      if (!lost) {
        return
      }
      const before = server.batch
      const known = write(lost, tab.seen[lost.field])
      if (known.ok && server.batch === before) {
        // Repeated after others saved, it still answers with the batch it made the first time.
        expect(FIELDS[lost.field].read(specOf(known.batch))).toEqual(lost.value)
        counts.replayed += 1
      }
      tab.lost = null
      if (known.ok) {
        accept(tab, lost, known, saved(tab, lost.field))
      }
    },
    propose() {
      const field = pick(random, NAMES)
      proposals[field] = pick(random, FIELDS[field].typed)
      trace.push(`  ${field}`)
    },
    /** Records offers a proposal as an edit over the value its own read showed. */
    confirm(tab: Tab) {
      const field = pick(random, Object.keys(proposals)) as string | undefined
      if (!field || tab.lost) {
        return
      }
      const value = proposals[field]
      const shown = saved(tab, field)
      const answer = write(request(tab, field, value, shown), [shown])
      if (answer.ok) {
        delete proposals[field]
        counts.confirmed += 1
        tab.view = answer.batch
        render(tab)
      }
    },
    /** An edit planned on an earlier read and sent at the latest revision, as a replan does. */
    replanned(tab: Tab) {
      const field = pick(random, NAMES)
      const shown = saved(tab, field)
      const sent = request(tab, field, pick(random, FIELDS[field].typed), shown)
      write({ ...sent, revision: server.batch.revision }, [shown])
    },
  }

  /** Someone else's event between this tab's read of the revision and its save arriving. */
  function between() {
    const [name, event] = pick(
      random,
      Object.entries(events).filter(([key]) => ['propose', 'confirm', 'replanned'].includes(key)),
    )
    const tab = newTab()
    render(tab)
    trace.push(`  between: ${name}`)
    event(tab)
  }

  const weights: [keyof typeof events, number][] = [
    ['read', 4],
    ['type', 6],
    ['undo', 2],
    ['resolve', 3],
    ['save', 7],
    ['retry', 3],
    ['propose', 1],
    ['confirm', 1],
    ['replanned', 1],
  ]
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0)
  tabs.forEach(render)

  for (let step = 0; step < steps; step += 1) {
    let roll = random() * total
    const [name] = weights.find(([, weight]) => (roll -= weight) < 0)!
    const index = Math.floor(random() * tabs.length)
    trace.push(`${index + 1}:${name}`)
    try {
      events[name](tabs[index])
    } catch (error) {
      throw new Error(`Seed ${seed} failed at step ${step} after [${trace.join(', ')}]`, {
        cause: error,
      })
    }
  }
  return counts
}

describe('record edits from two tabs, with proposals, Undo, lost answers and retries', () => {
  it('never replaces a value its operator neither saw nor chose to replace', () => {
    const executed = executedTuples('frontend/record-edits', 'default')
    const total: Record<string, number> = {}
    for (let seed = 1; seed <= runs('frontend/record-edits'); seed += 1) {
      executed.add(seed, 1000)
      for (const [event, count] of Object.entries(run(seed, 1000))) {
        total[event] = (total[event] ?? 0) + count
      }
    }
    executed.report()
    for (const [event, count] of Object.entries(total)) {
      expect(count, event).toBeGreaterThan(0)
    }
  })
})
