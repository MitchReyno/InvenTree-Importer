import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CaptureEditDto, CaptureSnapshotDto } from '@invimport/contracts'
import { executedTuples, runs } from '@invimport/test-kit'
import { expect, test, vi } from 'vitest'
import { CaptureEditor } from '#/components/capture/CaptureEditor'
import type { CaptureEdit } from '#/capture/types'
import { a, batch, observedLocation, partId } from '#/test/operator-review'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import { QuickLotEdit } from './QuickLotEdit'

/*
 * Values typed, switched, cleared and typed back in each form that edits a lot or its Part. After
 * every step the form offers to save, and reports itself unsaved, only while a saved value would
 * differ. What it then sends is exactly the fields that would.
 */

const HARNESS = 'frontend/lot-edit-fields'
const STEPS = 8
const RUN_MS = 3000

type Fields = Record<string, unknown>

type Step = (pick: <T>(values: readonly T[]) => T) => Promise<void> | void

interface Model {
  /** The fields as the form should save them, worked out from what was done to its controls. */
  fields: () => Fields
  steps: Record<string, Step>
  /** Whether what is entered can be saved at all. */
  complete: () => boolean
}

interface Form {
  subject: string
  save: string
  render: (props: { edit: CaptureEdit; onDirty: (dirty: boolean) => void }) => void
  model: () => Model
}

const user = userEvent.setup()

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const enter = (name: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } })

const lot = batch.lots.find((item) => item.id === a)!
const spec = {
  name: 'Carbon film resistor',
  category: {
    observation_id: 'e0000000-0000-4000-8000-0000000000c1',
    target_context_id: batch.observations[0].target_context_id,
    model: 'category' as const,
    pk: '81',
  },
  parameters: [],
  manufacturer: null,
  supplier: null,
  tags: ['axial', 'thin'],
}
const withNewPart = {
  ...batch,
  parts: batch.parts.map((part) => ({ ...part, choice: { mode: 'create' as const, spec } })),
  observations: [
    ...batch.observations,
    {
      id: spec.category.observation_id,
      model: 'category' as const,
      pk: '81',
      mapping: { kind: 'category' as const },
      target_context_id: spec.category.target_context_id,
      label: 'Resistors',
      observed_at: '2026-11-02T12:00:00.000Z',
    },
  ],
} as CaptureSnapshotDto

const place = {
  mode: 'set',
  value: {
    observation_id: observedLocation,
    target_context_id: batch.observations[0].target_context_id,
    model: 'location',
    pk: '43',
  },
}

const LOCATIONS: Record<string, [string | RegExp, string | RegExp, unknown]> = {
  inherit: ['Use batch default', 'Use batch default', { mode: 'inherit' }],
  clear: ['No location (explicit)', 'Explicitly clear', { mode: 'clear' }],
  drawer: [/^Drawer 4/, /^Drawer 4/, place],
}

const MODES = ['set', 'unknown', 'clear', 'unset', 'inherit']

function lotFields(quick: boolean): Model {
  const opened = structuredClone(lot)
  let mode: string = opened.quantity.mode
  let text = opened.quantity.mode === 'set' ? opened.quantity.value : ''
  let location: unknown = opened.location
  let { label } = opened
  let part = opened.part_subject_id

  const quantity = () => (mode === 'set' ? { mode, value: text.trim() } : { mode })

  return {
    fields: () => ({
      quantity: quantity(),
      location,
      ...(quick ? {} : { label, part_subject_id: part }),
    }),
    complete: () => mode !== 'set' || text.trim() !== '',
    steps: {
      mode(pick) {
        const next = pick(MODES)
        if (next === mode) {
          return
        }
        if (!quick) {
          text = ''
        }
        mode = next
        enter(quick ? 'Quantity' : 'Quantity mode', next)
      },
      quantity(pick) {
        if (mode === 'set') {
          text = pick(['17', '17 ', '5', ''].filter((value) => quick || value !== '17 '))
          enter(quick ? 'Exact pieces' : /^Exact quantity/, text)
        }
      },
      async location(pick) {
        const [quickly, fully, value] = LOCATIONS[pick(Object.keys(LOCATIONS))]
        location = value
        await pickOption(user, quick ? 'Location' : 'Location selection', quick ? quickly : fully)
      },
      ...(quick
        ? undefined
        : ({
            label(pick) {
              label = pick(['Packet A', 'Packet Z'])
              enter('Lot label', label)
            },
            lookup: (pick) => void enter('Location record ID', pick(['43', '9', ''])),
            async part(pick) {
              const [name, id] = pick<[string, string | null]>([
                ['Not linked yet', null],
                ['Shared resistor', partId],
              ])
              part = id
              await pickOption(user, 'Shared Part proposal', name)
            },
          } satisfies Record<string, Step>)),
    },
  }
}

function partFields(): Model {
  let label = 'Shared resistor'
  let creating = true
  let name = spec.name
  let tags = 'axial, thin'

  const choice = () =>
    creating
      ? {
          mode: 'create',
          spec: { ...spec, name, tags: tags.split(',').flatMap((tag) => tag.trim() || []) },
        }
      : { mode: 'unset' }

  return {
    fields: () => ({ label, choice: choice() }),
    complete: () => !creating || name !== '',
    steps: {
      label(pick) {
        label = pick(['Shared resistor', 'Mine'])
        enter('Part label', label)
      },
      action(pick) {
        creating = pick([true, false])
        fireEvent.click(
          screen.getByRole('button', { name: creating ? 'Create a Part' : 'Reuse a Part' }),
        )
      },
      name(pick) {
        if (creating) {
          name = pick([spec.name, 'Other', ''])
          enter('New Part name', name)
        }
      },
      tags(pick) {
        if (creating) {
          tags = pick(['axial, thin', 'axial,thin,', 'axial', ''])
          enter(/^New Part tags/, tags)
        }
      },
      // Kept with their company, and there is none.
      number(pick) {
        if (creating) {
          enter(pick(['Manufacturer part number', 'Supplier SKU']), pick(['X-1', '']))
        }
      },
      lookup(pick) {
        if (!creating) {
          enter('Existing Part record ID', pick(['29', '']))
        }
      },
    },
  }
}

const editor =
  (shown: CaptureSnapshotDto, selected: string): Form['render'] =>
  ({ edit, onDirty }) =>
    void render(
      <CaptureEditor
        batch={shown}
        selected={selected}
        frozen={false}
        onDirty={onDirty}
        edit={edit}
      />,
    )

const FORMS: Record<string, Form> = {
  quick: {
    subject: a,
    save: 'Save lot values',
    render: ({ edit, onDirty }) =>
      void render(
        <QuickLotEdit
          batch={batch}
          lot={lot}
          disabled={false}
          edit={edit}
          onDirtyChange={onDirty}
        />,
      ),
    model: () => lotFields(true),
  },
  lot: {
    subject: a,
    save: 'Save human changes',
    render: editor(batch, a),
    model: () => lotFields(false),
  },
  part: {
    subject: partId,
    save: 'Save human changes',
    render: editor(withNewPart, partId),
    model: partFields,
  },
}

function differing(saved: Fields, entered: Fields) {
  return Object.fromEntries(
    Object.entries(entered).filter(
      ([name, value]) => JSON.stringify(value) !== JSON.stringify(saved[name]),
    ),
  )
}

async function sequence(seed: number) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const kind = Object.keys(FORMS)[seed % 3]
  const form = FORMS[kind]
  const edit = vi.fn<CaptureEdit>(async () => false)
  const onDirty = vi.fn()
  form.render({ edit, onDirty })
  const model = form.model()
  const saved = structuredClone(model.fields())
  const trace: string[] = [kind]

  const save = () => screen.getByRole<HTMLButtonElement>('button', { name: form.save })

  try {
    for (let step = 0; step < STEPS; step += 1) {
      const name = pick(Object.keys(model.steps))
      await model.steps[name]((values) => {
        const value = pick(values)
        trace.push(`${name} ${JSON.stringify(value)}`)
        return value
      })
      const changes = differing(saved, model.fields())
      const unsaved = Object.keys(changes).length > 0
      expect({ offered: !save().disabled, unsaved: onDirty.mock.lastCall?.[0] ?? false }).toEqual({
        offered: unsaved,
        unsaved,
      })
      if (unsaved && model.complete()) {
        trace.push('save')
        const sent = edit.mock.calls.length
        fireEvent.click(save())
        await waitFor(() => expect(edit).toHaveBeenCalledTimes(sent + 1))
        await waitFor(() => expect(save()).toBeEnabled())
        const change: CaptureEditDto['change'] = edit.mock.lastCall![0]
        expect(change).toEqual({
          kind: kind === 'part' ? 'part' : 'lot',
          id: form.subject,
          ...changes,
        })
      }
    }
  } catch (error) {
    throw new Error(`Seed ${seed} failed after [${trace.join(', ')}]`, { cause: error })
  }
  cleanup()
}

test(
  'a form saves exactly the fields whose saved value would differ',
  { timeout: runs(HARNESS) * RUN_MS + 60_000 },
  async () => {
    const executed = executedTuples(HARNESS, 'default')
    try {
      for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
        executed.add(seed, STEPS)
        await sequence(seed)
      }
    } finally {
      executed.report()
    }
  },
)
