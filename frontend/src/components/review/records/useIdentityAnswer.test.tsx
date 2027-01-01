import { useEffect, useState } from 'react'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type {
  CaptureObservationDto,
  CaptureSnapshotDto,
  FieldQuestionDto,
} from '@invimport/contracts'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { deferred } from '#/test/deferred'
import { fixtureScope, render } from '#/test/render'
import {
  IDENTITY_IDS,
  identityBatch,
  identityId,
  identityRef,
  identitySpec,
} from '#/test/identity-batch'
import {
  category as inInventree,
  categoryCatalogue,
} from '#/components/capture/fixtures/category-catalogue'
import { picker, pickerText, pickOption } from '#/test/picker'
import type { Save } from './draft'
import { useIdentityAnswer } from './useIdentityAnswer'

const lotId = IDENTITY_IDS.lot

type Options = Parameters<typeof useIdentityAnswer>[0]

function Answer({ onUnsaved, ...options }: Options & { onUnsaved: (unsaved: boolean) => void }) {
  const { form, unsaved } = useIdentityAnswer(options)
  useEffect(() => onUnsaved(unsaved), [onUnsaved, unsaved])
  return form
}

describe('useIdentityAnswer', () => {
  const identityBasis = 'c'.repeat(64)

  const asked = (field: 'mpn' | 'manufacturer', options: string[]): FieldQuestionDto => ({
    lot_id: lotId,
    field,
    prompt: field === 'mpn' ? 'Which part number is on the reel?' : 'Who made it?',
    step: {
      id: field,
      prompt: 'Which?',
      assumption: 'Held until answered.',
      answer: {
        kind: 'choice',
        // As `fieldQuestions` labels them: the agent's own value first, as "Keep …".
        options: options.map((value, index) => ({
          id: String(index),
          label: index === 0 ? `Keep ${value}` : value,
        })),
        other: true,
      },
    },
    identity: {
      // Each MPN with the manufacturer read beside it: the second candidate is another company's.
      options: options.map((value, index) => ({
        value,
        ...(field === 'mpn' ? { manufacturer: ['Lite-On', 'Kingbright'][index] } : {}),
      })),
      mpn: 'LTST-C191KRKT',
      manufacturer: 'Lite-On',
    },
    basis: identityBasis,
  })

  const questions = [
    asked('mpn', ['LTST-C191KRKT', 'LTST-C190KRKT']),
    asked('manufacturer', ['Lite-On', 'Kingbright']),
  ]
  const lite = identityRef(IDENTITY_IDS.company, 'company', '61')

  function show(
    batch: CaptureSnapshotDto = identityBatch(),
    shown: FieldQuestionDto[] = questions,
    category?: string,
  ) {
    const save = vi.fn<Save>(async () => true)
    const report = vi.fn<(dirty: boolean) => void>()
    const onUnsaved = vi.fn<(unsaved: boolean) => void>()
    const onAnswered = vi.fn()

    // What each save was sent with; planning again is `Batch`'s to ask for.
    const sent: Save = (change, basis, after) =>
      after ? save(change, basis, after) : basis ? save(change, basis) : save(change)

    const at = (next: CaptureSnapshotDto, asking = shown) => (
      <BatchCommandsProvider value={batchCommands()}>
        <Answer
          batch={next}
          lotId={lotId}
          questions={asking}
          proposedCategoryId={category}
          save={sent}
          disabled={false}
          report={report}
          onUnsaved={onUnsaved}
          onAnswered={onAnswered}
        />
      </BatchCommandsProvider>
    )

    const view = render(at(batch))

    return {
      save,
      report,
      onUnsaved,
      unmount: view.unmount,
      lines: screen.getByRole('group', { name: 'Answer: identity' }),
      rerender: (next: CaptureSnapshotDto, asking?: FieldQuestionDto[]) =>
        view.rerender(at(next, asking)),
    }
  }

  it('opens prefilled from the chosen candidates and starts the lot’s Part with the basis', async () => {
    const user = userEvent.setup()
    const { save, lines } = show()
    await user.click(within(lines).getByRole('button', { name: 'LTST-C190KRKT' }))
    await user.click(within(lines).getByRole('button', { name: 'Keep Lite-On' }))
    expect(within(lines).getByRole('textbox', { name: 'MPN' })).toHaveProperty(
      'value',
      'LTST-C190KRKT',
    )
    expect(within(lines).getByRole('textbox', { name: 'New Part name' })).toHaveProperty(
      'value',
      'LED 0603 red',
    )
    // Nothing changes until the identity is confirmed.
    expect(save).not.toHaveBeenCalled()
    await pickOption(user, 'Category', 'LEDs', lines)
    await user.click(within(lines).getByRole('button', { name: 'Confirm identity' }))
    expect(save).toHaveBeenCalledExactlyOnceWith(
      {
        kind: 'start_part',
        label: 'LED 0603 red',
        spec: {
          name: 'LED 0603 red',
          category: identityRef(IDENTITY_IDS.category, 'category', '81'),
          parameters: [],
          manufacturer: { company: lite, mpn: 'LTST-C190KRKT' },
          supplier: null,
          tags: [],
        },
        lot_ids: [lotId],
      },
      { field_basis: { lot_id: lotId, basis: identityBasis, manufacturer_name: 'Lite-On' } },
    )
  })

  it('waits for the operator when the question changes after they chose, and sends the one they checked', async () => {
    const user = userEvent.setup()
    const { save, lines, rerender } = show(identityBatch(), questions, IDENTITY_IDS.category)
    await user.click(within(lines).getByRole('button', { name: 'LTST-C190KRKT' }))
    await user.click(within(lines).getByRole('button', { name: 'Keep Lite-On' }))
    // A newer Examine identity lands while the form is open.
    const newer = 'e'.repeat(64)
    const identity = { options: [{ value: 'OTHER' }], mpn: 'OTHER', manufacturer: 'Kingbright' }
    rerender(
      identityBatch(),
      questions.map((question) => ({ ...question, identity, basis: newer })),
    )
    const confirm = within(lines).getByRole('button', { name: 'Confirm identity' })
    expect(confirm).toBeDisabled()
    expect(within(lines).getByRole('textbox', { name: 'MPN' })).toHaveValue('LTST-C190KRKT')
    await user.click(within(lines).getByRole('button', { name: 'I’ve checked my answer' }))
    // What they checked is what is sent, the manufacturer included.
    expect(within(lines).getByRole('textbox', { name: 'MPN' })).toHaveValue('LTST-C190KRKT')
    expect(within(lines).getByRole('textbox', { name: 'Manufacturer' })).toHaveValue('Lite-On')
    await user.click(confirm)
    expect(save).toHaveBeenCalledOnce()
    expect(save.mock.calls[0][1]?.field_basis).toEqual({
      lot_id: lotId,
      basis: newer,
      manufacturer_name: 'Lite-On',
    })
  })

  it('is unsaved from the first change until its answer is saved', async () => {
    const user = userEvent.setup()
    const { save, report, lines } = show(identityBatch(), questions, IDENTITY_IDS.category)
    await user.click(within(lines).getByRole('button', { name: 'Something else' }))
    expect(report).not.toHaveBeenCalledWith(true)
    await user.type(within(lines).getByRole('textbox', { name: 'MPN' }), '-A')
    expect(report).toHaveBeenLastCalledWith(true)
    save.mockResolvedValueOnce(false)
    await user.click(within(lines).getByRole('button', { name: 'Confirm identity' }))
    expect(report).toHaveBeenLastCalledWith(true)
    await user.click(within(lines).getByRole('button', { name: 'Confirm identity' }))
    expect(report).toHaveBeenLastCalledWith(false)
  })

  it('keeps an unsaved answer when the lot’s Part becomes an existing one, to discard', async () => {
    const user = userEvent.setup()
    const { save, report, lines, rerender } = show()
    await user.click(within(lines).getByRole('button', { name: 'Something else' }))
    await user.type(within(lines).getByRole('textbox', { name: 'MPN' }), '-A')
    const mapped = identityBatch({ mode: 'unset' })
    mapped.parts[0].choice = { mode: 'set', value: identityRef('p', 'part', '7') } as never
    rerender(mapped)
    expect(within(lines).getByRole('textbox', { name: 'MPN' })).toHaveValue('LTST-C191KRKT-A')
    expect(within(lines).getByRole('button', { name: 'Confirm identity' })).toBeDisabled()
    await user.click(within(lines).getByRole('button', { name: 'Discard my answer' }))
    expect(report).toHaveBeenLastCalledWith(false)
    expect(screen.getByText(/Part is an existing InvenTree Part/)).toBeVisible()
    expect(save).not.toHaveBeenCalled()
  })

  it('brings each MPN’s own manufacturer, unless the operator has given one', async () => {
    const user = userEvent.setup()
    const { lines } = show()

    const choose = (name: string) => user.click(within(lines).getByRole('button', { name }))

    const maker = () => within(lines).getByRole('textbox', { name: 'Manufacturer' })

    await choose('LTST-C190KRKT')
    expect(maker()).toHaveValue('Kingbright')
    await choose('Keep LTST-C191KRKT')
    expect(maker()).toHaveValue('Lite-On')
    await user.clear(maker())
    await user.type(maker(), 'Osram')
    await choose('LTST-C190KRKT')
    expect(maker()).toHaveValue('Osram')
  })

  it('reads a category into a batch with none, keeping the answer, and starts the Part with it', async () => {
    const user = userEvent.setup()
    const read = identityBatch()
    const without = read.observations.filter((item) => item.model !== 'category')
    const category = read.observations.find((item) => item.model === 'category')!
    const save = vi.fn<Save>(async () => true)

    /** `Batch` adds what is read to the batch it shows, without a new revision. */
    function Open() {
      const [batch, setBatch] = useState({ ...read, observations: without })

      const observe = async () => {
        setBatch(read)
        return category
      }

      return (
        <BatchCommandsProvider value={batchCommands({ observe })}>
          <Answer
            batch={batch}
            lotId={lotId}
            questions={questions}
            save={save}
            disabled={false}
            report={() => {}}
            onUnsaved={() => {}}
            onAnswered={() => {}}
          />
        </BatchCommandsProvider>
      )
    }

    const catalogue = categoryCatalogue(
      [inInventree('81', 'Optoelectronics/LEDs')],
      fixtureScope.targetContextId,
    )
    render(<Open />, { clients: { catalogue } })
    const lines = screen.getByRole('group', { name: 'Answer: identity' })
    await user.click(within(lines).getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    await pickOption(user, 'Category', 'LEDs · Optoelectronics/LEDs · #81', lines)
    expect(pickerText('Category', lines)).toBe('LEDs')

    await user.click(within(lines).getByRole('button', { name: 'Confirm identity' }))
    expect(save).toHaveBeenCalledOnce()
    expect(save.mock.calls[0][0]).toMatchObject({
      kind: 'start_part',
      spec: {
        category: identityRef(IDENTITY_IDS.category, 'category', '81'),
        manufacturer: { mpn: 'LTST-C191KRKT' },
      },
    })
  })

  it('keeps what is typed while a category is read', async () => {
    const user = userEvent.setup()
    const whole = identityBatch()
    const led = whole.observations.find((item) => item.model === 'category')!
    const reading = deferred<CaptureObservationDto | null>()
    const batch = { ...whole, observations: [] }

    const at = (shown: CaptureSnapshotDto) => (
      <Answer
        batch={shown}
        lotId={lotId}
        questions={questions}
        save={vi.fn<Save>(async () => true)}
        disabled={false}
        report={() => {}}
        onUnsaved={() => {}}
        onAnswered={() => {}}
      />
    )

    const catalogue = categoryCatalogue(
      [inInventree('81', 'Optoelectronics/LEDs')],
      fixtureScope.targetContextId,
    )
    const view = render(at(batch), {
      clients: { catalogue },
      commands: { observe: () => reading.promise },
    })
    await user.click(screen.getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    await pickOption(user, 'Category', /#81/)
    // Confirming now would start the Part with the choice made before this one.
    expect(screen.getByRole('button', { name: 'Confirm identity' })).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: 'New Part name' }), ' 20mA')
    view.rerender(at(whole))
    await act(async () => reading.resolve(led))
    expect(pickerText('Category')).toBe('LEDs')
    expect(screen.getByRole('textbox', { name: 'New Part name' })).toHaveValue('LED 0603 red 20mA')
    expect(screen.getByRole('button', { name: 'Confirm identity' })).toBeEnabled()
  })

  it('does not start the Part in a category that holds only subcategories', async () => {
    const user = userEvent.setup()
    const batch = identityBatch()
    const observations = batch.observations.map((item) =>
      item.model === 'category' ? { ...item, structural: true } : item,
    )
    show({ ...batch, observations })
    await user.click(screen.getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    await user.click(picker('Category'))
    expect(screen.getByRole('option', { name: /^LEDs/ })).toHaveAttribute('aria-disabled', 'true')
  })

  it('starts from the category Research proposes', async () => {
    const user = userEvent.setup()
    const { save, lines } = show(identityBatch(), questions, IDENTITY_IDS.category)
    await user.click(within(lines).getByRole('button', { name: 'Something else' }))
    await user.click(within(lines).getByRole('button', { name: 'Confirm identity' }))
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'start_part',
        spec: expect.objectContaining({
          category: identityRef(IDENTITY_IDS.category, 'category', '81'),
        }),
      }),
      { field_basis: { lot_id: lotId, basis: identityBasis, manufacturer_name: 'Lite-On' } },
    )
  })

  it('takes a kept value itself, not its label, and the manufacturer nobody asked about', async () => {
    const user = userEvent.setup()
    const { lines } = show(identityBatch(), [questions[0]])
    await user.click(within(lines).getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    expect(within(lines).getByRole('textbox', { name: 'MPN' })).toHaveValue('LTST-C191KRKT')
    expect(within(lines).getByRole('textbox', { name: 'Manufacturer' })).toHaveValue('Lite-On')
  })

  /** The batch once a save has drafted the manufacturer the catalogue lacked. */
  const withMaker = (draftId: string, revision = '10', spec?: object) =>
    identityBatch(spec && { mode: 'create', spec }, {
      revision,
      catalogue_drafts: [
        {
          draft_id: draftId,
          kind: 'manufacturer',
          value: { name: 'Kingbright' },
          version: revision,
          actor_id: identityId(4),
          created_at: '2026-12-01T00:00:00.000Z',
        },
      ],
    })

  /** Answers with a manufacturer the catalogue lacks, whose draft a save returns in the batch. */
  async function answerWithNewMaker(start: () => Promise<CaptureSnapshotDto | boolean>) {
    const user = userEvent.setup()
    const shown = show()
    shown.save.mockImplementation(async (change) => {
      if (change.kind !== 'catalogue_draft' || change.op !== 'create') {
        return start()
      }
      return withMaker(change.drafts[0].draft_id)
    })
    await user.click(within(shown.lines).getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    await user.click(within(shown.lines).getByRole('button', { name: 'Kingbright' }))
    await pickOption(user, 'Category', 'LEDs', shown.lines)
    await user.click(within(shown.lines).getByRole('button', { name: 'Confirm identity' }))
    return shown
  }

  it('drafts a manufacturer the catalogue lacks, then starts the Part on the batch that holds it', async () => {
    const { save, report } = await answerWithNewMaker(async () => true)
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    // The draft goes alone, checked as the answer is, so a name needing a choice drafts nothing.
    const [draftEdit, basisOfDraft] = save.mock.calls[0]
    expect(basisOfDraft?.field_basis).toEqual({
      lot_id: lotId,
      basis: identityBasis,
      manufacturer_name: 'Kingbright',
    })
    const { draft_id } = (draftEdit as { drafts: { draft_id: string }[] }).drafts[0]
    // The start follows at the revision the draft was saved at, not the one on screen.
    expect(save.mock.calls[1]).toEqual([
      expect.objectContaining({
        kind: 'start_part',
        spec: expect.objectContaining({
          manufacturer: {
            company: { draft_id, kind: 'manufacturer' },
            mpn: 'LTST-C191KRKT',
          },
        }),
      }),
      { field_basis: { lot_id: lotId, basis: identityBasis, manufacturer_name: 'Kingbright' } },
      '10',
    ])
    expect(report).toHaveBeenLastCalledWith(false)
  })

  /** Answers with a manufacturer drafted already, whose save is answered with `saved`. */
  async function answerWithDraft(draftId: string, saved: CaptureSnapshotDto) {
    const user = userEvent.setup()
    // The page knows of the draft, so it plans the start alone.
    const shown = show(withMaker(draftId), questions, IDENTITY_IDS.category)
    shown.save.mockResolvedValueOnce(saved)
    await user.click(within(shown.lines).getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    await user.click(within(shown.lines).getByRole('button', { name: 'Kingbright' }))
    await user.click(within(shown.lines).getByRole('button', { name: 'Confirm identity' }))
    return shown
  }

  it('starts the Part when a retry is answered for a manufacturer draft sent before it', async () => {
    // The draft the page knows was removed, and a new one sent in its place: two edits.
    const redrafted = identityId(701)
    const { save } = await answerWithDraft(identityId(700), withMaker(redrafted, '12'))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save.mock.calls[1]).toEqual([
      expect.objectContaining({
        kind: 'start_part',
        spec: expect.objectContaining({
          manufacturer: {
            company: { draft_id: redrafted, kind: 'manufacturer' },
            mpn: 'LTST-C191KRKT',
          },
        }),
      }),
      expect.anything(),
      '12',
    ])
  })

  it('keeps the answer when that save shows a Part another session gave another MPN', async () => {
    const draftId = identityId(700)
    const manufacturer = { company: { draft_id: draftId, kind: 'manufacturer' }, mpn: 'OTHER-1' }
    const saved = withMaker(draftId, '11', identitySpec(manufacturer))
    const { save, report } = await answerWithDraft(draftId, saved)
    save.mockResolvedValue(false)
    await waitFor(() => expect(report).toHaveBeenLastCalledWith(true))
    expect(screen.getByRole('textbox', { name: 'MPN' })).toHaveValue('LTST-C191KRKT')
  })

  it('keeps the answer when the Part can’t be started after its manufacturer was drafted', async () => {
    const { save, report, lines } = await answerWithNewMaker(async () => false)
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(report).toHaveBeenLastCalledWith(true)
    expect(within(lines).getByRole('textbox', { name: 'Manufacturer' })).toHaveValue('Kingbright')
  })

  it('gives a refused start’s answer to the form mounted after Processing reloads', async () => {
    let refuse: (saved: boolean) => void = () => undefined

    const { save, unmount } = await answerWithNewMaker(
      () => new Promise((resolve) => (refuse = resolve)),
    )
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    // The first save reloads Processing, so its form is gone when the second is refused.
    unmount()
    const [drafted] = save.mock.calls[0]
    const next = show(withMaker((drafted as { drafts: { draft_id: string }[] }).drafts[0].draft_id))
    await act(async () => refuse(false))
    expect(within(next.lines).getByRole('textbox', { name: 'Manufacturer' })).toHaveValue(
      'Kingbright',
    )
    expect(next.onUnsaved).toHaveBeenLastCalledWith(true)
    await userEvent.click(within(next.lines).getByRole('button', { name: 'Confirm identity' }))
    // The manufacturer is saved, so only the start is sent again.
    expect(next.save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'start_part' }),
      { field_basis: { lot_id: lotId, basis: identityBasis, manufacturer_name: 'Kingbright' } },
    )
    expect(within(next.lines).queryByRole('textbox')).toBeNull()
  })

  it('sets a started Part’s MPN and manufacturer, asking no name or category', async () => {
    const user = userEvent.setup()
    const started = identityBatch({
      mode: 'create',
      spec: identitySpec(),
    })
    const { save, lines } = show(started)
    await user.click(within(lines).getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    await user.click(within(lines).getByRole('button', { name: 'Keep Lite-On' }))
    expect(within(lines).queryByRole('textbox', { name: 'New Part name' })).toBeNull()
    await user.click(within(lines).getByRole('button', { name: 'Confirm identity' }))
    expect(save).toHaveBeenCalledExactlyOnceWith(
      {
        kind: 'record',
        target: { kind: 'manufacturer_part', part_subject_id: IDENTITY_IDS.part },
        operation: { op: 'set_mpn', company: lite, mpn: 'LTST-C191KRKT', base: null },
      },
      { field_basis: { lot_id: lotId, basis: identityBasis, manufacturer_name: 'Lite-On' } },
    )
  })

  it('asks which of two like-named manufacturers it is, and sends the one chosen', async () => {
    const user = userEvent.setup()
    const started = identityBatch({ mode: 'create', spec: identitySpec() })
    const known = started.observations.find((item) => item.model === 'company')!
    const other = { ...known, id: identityId(903), pk: '62', label: 'LITE-ON' }
    const { save, lines } = show({ ...started, observations: [...started.observations, other] })
    await user.click(within(lines).getByRole('button', { name: 'Keep LTST-C191KRKT' }))
    const confirm = within(lines).getByRole('button', { name: 'Confirm identity' })
    await user.click(confirm)
    expect(within(lines).getByRole('alert')).toHaveTextContent('Lite-On (#61), LITE-ON (#62)')
    expect(save).not.toHaveBeenCalled()

    await pickOption(user, 'Which manufacturer', 'LITE-ON (#62)', lines)
    // Another name drops the choice made for this one.
    const maker = within(lines).getByRole('textbox', { name: 'Manufacturer' })
    await user.type(maker, 'x')
    expect(within(lines).queryByRole('combobox', { name: 'Which manufacturer' })).toBeNull()
    await user.type(maker, '{Backspace}')
    await user.click(confirm)
    expect(save).not.toHaveBeenCalled()

    await pickOption(user, 'Which manufacturer', 'LITE-ON (#62)', lines)
    await user.click(confirm)
    expect(save).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        operation: expect.objectContaining({
          company: identityRef(identityId(903), 'company', '62'),
        }),
      }),
      { field_basis: { lot_id: lotId, basis: identityBasis, manufacturer_name: null } },
    )
  })
})
