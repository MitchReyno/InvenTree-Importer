import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { MediaSnapshotDto, ProcessingQuestionFigureDto } from '@invimport/contracts'
import type { ApiClients } from '#/context'
import { F, figure } from '#/test/question-figures'
import { photoEvidence } from '#/test/media-evidence'
import { render } from '#/test/render'
import { FigureWholePage } from './FigureWholePage'

function show(shown: ProcessingQuestionFigureDto, clients: ApiClients = {}) {
  render(<FigureWholePage figure={shown} batchId={F.batch} />, { clients })
}

const photo = photoEvidence(2, 'IMG_3020')

const outline = () => document.querySelector('[data-region-outline]')!

const at = (name: string) => Number(outline().getAttribute(name))

test('the picture’s region is outlined where it sits on the page', () => {
  show(figure(20))
  const page = screen.getByRole('img', {
    name: 'IMG_3020 with the picture’s region outlined',
  })
  expect(page).toHaveAttribute('viewBox', '0 0 4000 3000')
  expect([at('x'), at('y'), at('width'), at('height')]).toEqual([1840, 1210, 500, 280])
})

test('a straightened picture’s outline is turned back about its middle', () => {
  show(
    figure(20, {
      view: {
        region: { x: 1840, y: 1210, width: 500, height: 280 },
        quarter_turns: 0,
        straighten_millidegrees: 2500,
      },
    }),
  )
  expect(outline()).toHaveAttribute('transform', 'rotate(-2.5 2090 1350)')
})

test('without a page preview, it says the outline stands on its own', () => {
  show(figure(20, { evidence_label: undefined }))
  expect(screen.getByText(/The page preview isn’t available here/)).toBeVisible()
  expect(screen.queryByTestId('whole-page')).toBeNull()
  expect(
    screen.getByRole('img', { name: 'The page with the picture’s region outlined' }),
  ).toBeVisible()
})

test('a failed media read is an unavailable preview too', async () => {
  const media = {
    snapshot: async (): Promise<MediaSnapshotDto> => {
      throw new Error('down')
    },
  } as unknown as ApiClients['media']
  show(figure(20), { media })
  expect(await screen.findByText(/The page preview isn’t available here/)).toBeVisible()
})

test('the page itself shows once it is read, without the note', async () => {
  const media = {
    snapshot: async () => ({
      batch_id: F.batch,
      revision: '1',
      evidence: [photo],
      attachments: [],
      groups: [],
      derivations: [],
    }),
  } as unknown as ApiClients['media']
  const [version] = photo.versions
  show(
    figure(20, {
      source: {
        kind: 'evidence_page',
        evidence_id: photo.id,
        version_id: version.id,
        page: 1,
      },
    }),
    { media },
  )
  expect(await screen.findByTestId('whole-page')).toHaveAttribute(
    'src',
    expect.stringContaining(version.pages[0].preview_id),
  )
  expect(screen.queryByText(/The page preview isn’t available here/)).toBeNull()
})
