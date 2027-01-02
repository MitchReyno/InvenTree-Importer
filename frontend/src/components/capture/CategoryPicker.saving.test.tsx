import type { ReactElement } from 'react'
import { act, screen } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  CaptureObservationDto,
  CapturePartSpecDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { category, categoryCatalogue } from '#/components/capture/fixtures/category-catalogue'
import { CatalogueDraftEditor } from '#/components/review/records/CatalogueDraftEditor'
import { DraftOffers } from '#/components/review/records/DraftOffers'
import { PartDecision } from '#/components/review/records/PartDecision'
import { PartEditor } from '#/components/review/records/PartEditor'
import type { Save } from '#/components/review/records/draft'
import { deferred } from '#/test/deferred'
import { pickOption } from '#/test/picker'
import { batch as records, id, partA, partC, ref } from '#/test/records-stage'
import { render } from '#/test/render'

/** Nothing outside the form takes its focus here. */
const NO_TITLE = { current: null }

const batch = records as unknown as CaptureSnapshotDto
const spec = (batch.parts[0].choice as { spec: CapturePartSpecDto }).spec
const draftId = id(950)
const drafting = {
  ...batch,
  catalogue_drafts: [
    {
      draft_id: draftId,
      kind: 'category',
      value: { name: 'Film', parent: ref(901, 'category') },
      version: '1',
      actor_id: id(2),
      created_at: '2026-12-11T00:00:00.000Z',
    },
  ],
} as unknown as CaptureSnapshotDto

type Form = {
  form: (save: Save) => ReactElement
  picker: string
  saveButton: RegExp
  /** What else makes the form ready to save an earlier choice. */
  ready?: (user: UserEvent) => Promise<void>
}

const shared = { disabled: false, report: () => {} }

const forms: Record<string, Form> = {
  'a new Part': {
    form: (save) => (
      <PartDecision
        {...shared}
        batch={batch}
        latest={batch}
        save={save}
        subject={{ partId: partC }}
        proposed={{ name: 'Film 47R', categoryId: id(901) }}
      />
    ),
    picker: 'Existing category',
    saveButton: /^Start a new Part$/,
  },
  'a Part’s move': {
    form: (save) => (
      <PartEditor
        dropped={false}
        recordTitle={NO_TITLE}
        batch={batch}
        partId={partA}
        spec={{ ...spec, parameters: [] }}
        save={save}
        disabled={false}
        reportFor={() => shared.report}
      />
    ),
    picker: 'Move to category',
    saveButton: /^Save category$/,
    ready: (user) => pickOption(user, 'Move to category', 'Capacitors'),
  },
  'a category draft’s parent': {
    form: (save) => (
      <CatalogueDraftEditor {...shared} batch={drafting} draftId={draftId} save={save} unapplied />
    ),
    picker: 'Parent category',
    saveButton: /^Save$/,
    ready: (user) => user.type(screen.getByRole('textbox', { name: 'Name' }), 's'),
  },
  'a category draft offer': {
    form: (save) => (
      <DraftOffers
        batch={batch}
        partId={partA}
        spec={spec}
        offers={[{ field: 'category', name: 'Film', reason: null }]}
        save={save}
        disabled={false}
      />
    ),
    picker: 'Parent of Film',
    saveButton: /^Create Film/,
  },
}

test.each(Object.entries(forms))(
  '%s can’t be saved with the earlier category while another is read',
  async (_name, { form, picker, saveButton, ready }) => {
    const user = userEvent.setup()
    const reading = deferred<CaptureObservationDto | null>()
    const save = vi.fn<Save>(async () => true)
    render(form(save), {
      clients: {
        catalogue: categoryCatalogue([category('34', 'Relays')], batch),
      },
      commands: { observe: () => reading.promise },
    })
    await ready?.(user)

    const button = () => screen.getByRole('button', { name: saveButton })

    expect(button()).toBeEnabled()

    await pickOption(user, picker, /#34/)
    expect(button()).toBeDisabled()

    await act(async () => reading.resolve(null))
    expect(button()).toBeEnabled()
    expect(save).not.toHaveBeenCalled()
  },
)
