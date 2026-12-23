import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AskingField, CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import type { Asked } from '#/records/field-rows'
import { forgetRefused } from '#/records/refused-answers'
import { IDENTITY_IDS, identityBatch } from '#/test/identity-batch'
import { pickOption } from '#/test/picker'
import { render } from '#/test/render'
import type { Save } from './draft'
import { useIdentityQuestion } from './useIdentityQuestion'

const lotId = IDENTITY_IDS.lot

const question = (field: 'mpn' | 'manufacturer', basis = 'a'): FieldQuestionDto => ({
  lot_id: lotId,
  field,
  prompt: 'Which?',
  step: { id: field, prompt: 'Which?', assumption: 'Left as it is.', answer: { kind: 'text' } },
  identity: { options: [], mpn: 'LTST-C191KRKT', manufacturer: 'Lite-On' },
  basis: basis.repeat(64),
})

const line = (field: Asked['field']): Asked => ({ field, line: 'question' })

type Asking = { asked: Asked[]; questions: FieldQuestionDto[] }

const BOTH: Asking = {
  asked: [line('mpn'), line('manufacturer')],
  questions: [question('mpn'), question('manufacturer')],
}

/** What Examine can do to the questions between an answer's two saves. */
const MEANWHILE: Record<string, Asking> = {
  'nothing changes': BOTH,
  'the questions change': {
    asked: BOTH.asked,
    questions: [question('mpn', 'b'), question('manufacturer', 'b')],
  },
  'one question closes': {
    asked: [line('manufacturer')],
    questions: [question('manufacturer', 'b')],
  },
  'both questions close': { asked: [], questions: [] },
}

function Host({
  batch,
  asking,
  save,
  onKept,
}: {
  batch: CaptureSnapshotDto
  asking: Asking
  save: Save
  onKept: (field: AskingField, kept: boolean) => void
}) {
  const identity = useIdentityQuestion({
    batch,
    lotId,
    ...asking,
    save,
    disabled: false,
    report: () => undefined,
    onKept,
  })
  return (
    <>
      <div key="mpn">
        {identity.line('mpn')}
        {identity.under === 'mpn' && identity.form}
      </div>
      <div key="manufacturer">
        {identity.line('manufacturer')}
        {identity.under === 'manufacturer' && identity.form}
      </div>
    </>
  )
}

/** The batch once the answer's first save has drafted its new manufacturer. */
const withMaker = (draftId: string) =>
  ({
    ...identityBatch(),
    revision: '10',
    catalogue_drafts: [{ draft_id: draftId, kind: 'manufacturer', value: { name: 'Kingbright' } }],
  }) as unknown as CaptureSnapshotDto

const maker = () => screen.queryByRole('textbox', { name: 'Manufacturer' })

/** Answers with a new manufacturer, up to its second save, which `settle` answers. */
async function answerToSecondSave(reloads: boolean, meanwhile: Asking) {
  const user = userEvent.setup()
  const kept = new Map<AskingField, boolean>()

  const onKept = (field: AskingField, value: boolean) => void kept.set(field, value)

  let settle: (saved: boolean) => void = () => undefined

  let saved = identityBatch()
  const save = vi.fn<Save>(async (change) => {
    if (change.kind === 'catalogue_draft' && change.op === 'create') {
      saved = withMaker(change.drafts[0].draft_id)
      return saved
    }
    return new Promise<boolean>((resolve) => (settle = resolve))
  })

  // Processing is keyed by revision, so there the first save mounts a new form.
  const at = (key: string, batch: CaptureSnapshotDto, asking: Asking) => (
    <Host key={key} batch={batch} asking={asking} save={save} onKept={onKept} />
  )

  const view = render(at('9', saved, BOTH))
  await user.click(screen.getByRole('button', { name: /^Answer MPN/ }))
  await user.click(screen.getByRole('button', { name: 'Check and answer' }))
  await user.clear(maker()!)
  await user.type(maker()!, 'Kingbright')
  await pickOption(
    user,
    'Category',
    'LEDs',
    screen.getByRole('group', { name: 'Answer: identity' }),
  )
  await user.click(screen.getByRole('button', { name: 'Confirm identity' }))
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
  view.rerender(at(reloads ? '10' : '9', saved, meanwhile))

  const ask = (asking: Asking) => view.rerender(at(reloads ? '10' : '9', saved, asking))

  return { user, save, kept, ask, settle: (value: boolean) => act(async () => settle(value)) }
}

describe('useIdentityQuestion', () => {
  afterEach(() => forgetRefused(''))

  const cases = [true, false].flatMap((reloads) =>
    Object.keys(MEANWHILE).map((meanwhile) => ({ reloads, meanwhile })),
  )

  it.each(cases)(
    'shows a refused answer until it is saved or discarded (reloads: $reloads, $meanwhile)',
    async ({ reloads, meanwhile }) => {
      const asking = MEANWHILE[meanwhile]
      const { user, kept, settle } = await answerToSecondSave(reloads, asking)
      await settle(false)
      expect(maker()).toBeVisible()
      expect(maker()).toHaveValue('Kingbright')
      // Its rows stay, so Review has somewhere to show the form.
      expect([kept.get('mpn'), kept.get('manufacturer')]).toEqual([true, true])
      const form = within(screen.getByRole('group', { name: 'Answer: identity' }))
      const confirm = form.getByRole('button', { name: 'Confirm identity' })
      if (meanwhile === 'nothing changes') {
        expect(confirm).toBeEnabled()
        return
      }
      expect(confirm).toBeDisabled()
      if (!asking.asked.length) {
        await user.click(form.getByRole('button', { name: 'Discard my answer' }))
        expect(maker()).toBeNull()
        expect(kept.get('mpn')).toBe(false)
      }
    },
  )

  it('keeps what was edited in a refused answer when a question moves', async () => {
    const { user, settle, ask } = await answerToSecondSave(true, BOTH)
    await settle(false)
    await user.type(screen.getByRole('textbox', { name: 'MPN' }), '-X')
    // The form sat under the MPN's line, which is gone.
    ask(MEANWHILE['one question closes'])
    expect(screen.getByRole('textbox', { name: 'MPN' })).toHaveValue('LTST-C191KRKT-X')
    ask(MEANWHILE['both questions close'])
    expect(screen.getByRole('textbox', { name: 'MPN' })).toHaveValue('LTST-C191KRKT-X')
  })

  it.each(cases)(
    'keeps nothing of an accepted answer (reloads: $reloads, $meanwhile)',
    async ({ reloads, meanwhile }) => {
      const { kept, settle } = await answerToSecondSave(reloads, MEANWHILE[meanwhile])
      await settle(true)
      expect(maker()).toBeNull()
      expect(kept.get('mpn')).toBe(false)
    },
  )
})
