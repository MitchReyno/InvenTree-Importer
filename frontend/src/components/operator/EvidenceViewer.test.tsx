import { useEffect } from 'react'
import { imageSizes } from '@invimport/contracts/media'
import { useNavigationGuard } from '#/navigation/useNavigationGuard'
import { withEvidence } from '#/operator/evidence-location'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { MediaEvidenceDto, MediaVersionDto } from '@invimport/contracts'
import { EvidenceViewer } from './EvidenceViewer'
import { mediaDisplayLabels } from '#/media/identity-labels'
import { setDebugMode } from '#/test/debug-mode'
import { listedOptions, picker, pickerText } from '#/test/picker'
import { latestLibrary, libraries, settleLibrary } from '#/test/pan-zoom-library'

vi.mock('react-zoom-pan-pinch', () => import('#/test/pan-zoom-library'))

beforeEach(() => {
  libraries.length = 0
})
afterEach(() => setDebugMode(false))

const STAGE_LABEL = 'Evidence image; pinch or ctrl+scroll to zoom, scroll or drag to move'

const original: MediaVersionDto = {
  id: '20000000-0000-4000-8000-000000000002',
  evidence_id: '10000000-0000-4000-8000-000000000001',
  kind: 'original',
  digest: 'a'.repeat(64),
  byte_size: '1024',
  media_type: 'application/pdf',
  state: 'ready',
  decoder_build: 'fixture',
  recipe: null,
  pages: [
    {
      page: 1,
      width: 900,
      height: 1200,
      preview_id: '30000000-0000-4000-8000-000000000003',
      sizes: imageSizes(900, 1200),
    },
    {
      page: 2,
      width: 900,
      height: 1200,
      preview_id: '40000000-0000-4000-8000-000000000004',
      sizes: imageSizes(900, 1200),
    },
  ],
}
const evidence: MediaEvidenceDto = {
  id: original.evidence_id,
  label: 'Packing slip',
  group_id: null,
  linked_subject_ids: [],
  versions: [original],
}

const replacement: MediaVersionDto = {
  ...original,
  id: '50000000-0000-4000-8000-000000000005',
  pages: [
    {
      page: 1,
      width: 600,
      height: 800,
      preview_id: '60000000-0000-4000-8000-000000000006',
      sizes: imageSizes(600, 800),
    },
  ],
}

/**
 * Picks the version listed `index`th. The fixture's two versions are both originals of one file,
 * so they share a name; real evidence has one original and numbered crops.
 */
async function pickVersion(user: UserEvent, index: number) {
  await user.click(picker('Evidence source and version'))
  await user.click(within(screen.getByRole('listbox')).getAllByRole('option')[index])
}

test('selects exact document pages, zooms and keeps that page when polling adds a version', async () => {
  const restore = stubLayout(680, { width: 340, height: 460 })
  onTestFinished(restore)
  const user = userEvent.setup()
  const { rerender } = render(<EvidenceViewer batchId="batch" evidence={[evidence]} />)
  await user.selectOptions(screen.getByLabelText('Document page'), '2')
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    '/api/v1/batches/batch/media/previews/40000000-0000-4000-8000-000000000004',
  )
  await user.click(screen.getByRole('button', { name: 'Zoom in' }))
  await settleLibrary()
  expect(screen.getByText('150%')).toBeVisible()
  rerender(
    <EvidenceViewer
      batchId="batch"
      evidence={[{ ...evidence, versions: [replacement, original] }]}
    />,
  )
  expect(pickerText('Evidence source and version')).toBe('Packing slip · original')
  expect(screen.getByLabelText('Document page')).toHaveValue('2')
  expect(screen.getByText('150%')).toBeVisible()
  await pickVersion(user, 0)
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    '/api/v1/batches/batch/media/previews/60000000-0000-4000-8000-000000000006',
  )
  expect(screen.getByText('100%')).toBeVisible()
})

test('cut pages are offered by the numbers they have in their document, and picked by their own', async () => {
  const user = userEvent.setup()
  const cut: MediaVersionDto = {
    ...original,
    kind: 'derived',
    media_type: 'application/pdf',
    recipe: {
      version: 'pdf-page-extract/1',
      source_version_id: replacement.id,
      source_digest: 'a'.repeat(64),
      first_page: 140,
      last_page: 141,
    },
  }
  const long: MediaVersionDto = {
    ...replacement,
    media_type: 'application/pdf',
    state: 'limit_exceeded',
    pages: [],
  }
  onTestFinished(stubLayout(680, { width: 340, height: 460 }))
  render(<EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [cut, long] }]} />)
  const pages = screen.getByLabelText('Document page')
  expect(
    within(pages)
      .getAllByRole('option')
      .map((option) => option.textContent),
  ).toEqual(['Page 140', 'Page 141'])
  await user.selectOptions(pages, 'Page 141')
  expect(pages).toHaveValue('2')
  expect(screen.getByRole('img', { name: 'Packing slip · pages 140–141 · page 141' })).toBeVisible()
  await user.click(picker('Evidence source and version'))
  expect(
    screen.getByRole('option', {
      name: 'Packing slip · original · too long or too large to preview',
    }),
  ).toBeVisible()
})

test('never substitutes a removed version, page or preview identity', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<EvidenceViewer batchId="batch" evidence={[evidence]} />)
  await user.selectOptions(screen.getByLabelText('Document page'), '2')
  rerender(<EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [replacement] }]} />)
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(screen.getByText(/no replacement has been substituted/)).toBeVisible()
  rerender(
    <EvidenceViewer
      batchId="batch"
      evidence={[{ ...evidence, versions: [{ ...original, pages: [original.pages[0]] }] }]}
    />,
  )
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  rerender(
    <EvidenceViewer
      batchId="batch"
      evidence={[
        {
          ...evidence,
          versions: [
            {
              ...original,
              pages: [{ ...original.pages[1], preview_id: replacement.pages[0].preview_id }],
            },
          ],
        },
      ]}
    />,
  )
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  await user.selectOptions(screen.getByLabelText('Document page'), '2')
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    '/api/v1/batches/batch/media/previews/60000000-0000-4000-8000-000000000006',
  )
})

test('an empty source choice cannot replace the explicitly selected version', async () => {
  const user = userEvent.setup()
  render(
    <EvidenceViewer
      batchId="batch"
      evidence={[{ ...evidence, versions: [original, replacement] }]}
    />,
  )
  await pickVersion(user, 1)
  await user.click(picker('Evidence source and version'))
  expect(listedOptions()).toEqual(['Packing slip · original', 'Packing slip · original'])
  await user.keyboard('{Escape}')
  expect(pickerText('Evidence source and version')).toBe('Packing slip · original')
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    '/api/v1/batches/batch/media/previews/60000000-0000-4000-8000-000000000006',
  )
})

test('reports unavailable snapshots and retries only the selected failed preview', async () => {
  const user = userEvent.setup()
  render(<EvidenceViewer batchId="batch" evidence={[evidence]} unavailable />)
  expect(screen.getByText(/last retained snapshot/)).toBeVisible()
  const source = screen.getByRole('img').getAttribute('src')
  fireEvent.error(screen.getByRole('img'))
  expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded')
  // The stage shows the file's name on a glyph, never a broken image.
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(document.querySelector('[data-viewer-stage]')).toHaveTextContent('Packing slip')
  await user.click(screen.getByRole('button', { name: 'Retry selected preview' }))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('img')).toHaveAttribute('src', source)
})

function imageSource() {
  return (screen.getByRole('img') as HTMLImageElement).src
}

test('an upgrade that fails after a load keeps the image at the level that loaded', async () => {
  const photo: MediaVersionDto = {
    ...original,
    media_type: 'image/jpeg',
    pages: [
      {
        page: 1,
        width: 4032,
        height: 1008,
        preview_id: '80000000-0000-4000-8000-000000000008',
        sizes: imageSizes(4032, 1008),
      },
    ],
  }
  const restore = stubLayout(1200, { width: 900, height: 460 })
  try {
    const user = userEvent.setup()
    render(<EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [photo] }]} />)
    expect(screen.getByRole('img')).toHaveAttribute('sizes', '900px')
    const decoded = screen.getByRole('img').getAttribute('src')
    fireEvent.load(screen.getByRole('img'))
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(screen.getByRole('img')).toHaveAttribute('sizes', '1350px')
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    // Back on the source the browser decoded, with no choice of others left to the browser.
    expect(imageSource()).toBe(new URL(String(decoded), location.href).href)
    expect(screen.getByRole('img')).not.toHaveAttribute('srcset')
    // It stops upgrading for this page and retry.
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(screen.getByText('200%')).toBeVisible()
    expect(imageSource()).toBe(new URL(String(decoded), location.href).href)
  } finally {
    restore()
  }
})

test('a page shown again tries the sharper image again after an earlier upgrade failed', async () => {
  const photo: MediaVersionDto = {
    ...original,
    media_type: 'image/jpeg',
    pages: [
      {
        page: 1,
        width: 4032,
        height: 1008,
        preview_id: '80000000-0000-4000-8000-000000000008',
        sizes: imageSizes(4032, 1008),
      },
      {
        page: 2,
        width: 4032,
        height: 1008,
        preview_id: '80000000-0000-4000-8000-000000000009',
        sizes: imageSizes(4032, 1008),
      },
    ],
  }
  const restore = stubLayout(1200, { width: 900, height: 460 })
  onTestFinished(restore)
  const user = userEvent.setup()
  render(<EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [photo] }]} />)
  fireEvent.load(screen.getByRole('img'))
  await user.click(screen.getByRole('button', { name: 'Zoom in' }))
  await settleLibrary()
  fireEvent.error(screen.getByRole('img'))
  expect(screen.getByRole('img')).not.toHaveAttribute('srcset')
  // To page 2 and back before page 2 loads.
  await user.selectOptions(screen.getByLabelText('Document page'), '2')
  await user.selectOptions(screen.getByLabelText('Document page'), '1')
  await user.click(screen.getByRole('button', { name: 'Zoom in' }))
  await settleLibrary()
  expect(screen.getByRole('img')).toHaveAttribute('srcset')
  expect(screen.getByRole('img')).toHaveAttribute('sizes', '1350px')
})

test('a full page that fails after a move to a denser screen keeps the image that loaded', () => {
  const photo: MediaVersionDto = {
    ...original,
    media_type: 'image/jpeg',
    pages: [
      {
        page: 1,
        width: 4032,
        height: 1008,
        preview_id: '80000000-0000-4000-8000-000000000008',
        sizes: imageSizes(4032, 1008),
      },
    ],
  }
  const ratio = window.devicePixelRatio
  const restore = stubLayout(1200, { width: 900, height: 460 })
  const full = '/api/v1/batches/batch/media/previews/80000000-0000-4000-8000-000000000008'
  try {
    window.devicePixelRatio = 2
    const view = render(
      <EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [photo] }]} />,
    )
    // 900 px at 2× fits the 2048 px view size.
    expect(screen.getByRole('img')).toHaveAttribute('src', `${full}?size=view`)
    fireEvent.load(screen.getByRole('img'))
    // At 3× the same zoom needs the full page.
    window.devicePixelRatio = 3
    view.rerender(
      <EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [photo] }]} />,
    )
    expect(screen.getByRole('img')).toHaveAttribute('src', full)
    fireEvent.error(screen.getByRole('img'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(imageSource()).toBe(new URL(`${full}?size=view`, location.href).href)
    expect(screen.getByRole('img')).not.toHaveAttribute('srcset')
    // If the kept image fails too, the page has failed.
    fireEvent.error(screen.getByRole('img'))
    expect(screen.getByRole('alert')).toHaveTextContent('could not be loaded')
  } finally {
    window.devicePixelRatio = ratio
    restore()
  }
})

test('a new lot lifetime chooses its own evidence and resets zoom', async () => {
  const user = userEvent.setup()
  const { rerender } = render(<EvidenceViewer key="lot-a" batchId="batch" evidence={[evidence]} />)
  await user.click(screen.getByRole('button', { name: 'Zoom in' }))
  rerender(
    <EvidenceViewer
      key="lot-b"
      batchId="batch"
      evidence={[{ ...evidence, versions: [replacement] }]}
    />,
  )
  expect(pickerText('Evidence source and version')).toBe('Packing slip · original')
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    '/api/v1/batches/batch/media/previews/60000000-0000-4000-8000-000000000006',
  )
  expect(screen.getByText('100%')).toBeVisible()
})

test('exact source/version/page/preview link survives remount and refuses a changed preview', async () => {
  history.replaceState(null, '', '#batch/review/lots/lot?filter=warnings')
  const user = userEvent.setup()
  const view = render(<EvidenceViewer batchId="batch" lotId="lot" evidence={[evidence]} />)
  await user.selectOptions(screen.getByLabelText('Document page'), '2')
  const params = new URLSearchParams(location.hash.split('?')[1])
  expect(params.get('source')).toBe(evidence.id)
  expect(params.get('version')).toBe(original.id)
  expect(params.get('page')).toBe('2')
  expect(params.get('preview')).toBe(original.pages[1].preview_id)
  expect(params.get('filter')).toBe('warnings')
  view.unmount()
  const restored = render(<EvidenceViewer batchId="batch" lotId="lot" evidence={[evidence]} />)
  expect(screen.getByLabelText('Document page')).toHaveValue('2')
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    expect.stringContaining(original.pages[1].preview_id),
  )
  restored.rerender(
    <EvidenceViewer
      batchId="batch"
      lotId="lot"
      evidence={[
        {
          ...evidence,
          versions: [
            {
              ...original,
              pages: [{ ...original.pages[1], preview_id: replacement.pages[0].preview_id }],
            },
          ],
        },
      ]}
    />,
  )
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(screen.getByText(/no replacement has been substituted/)).toBeVisible()
  history.replaceState(null, '', '#')
})

test('partial or malformed evidence links cannot fall back to the first ready source', () => {
  history.replaceState(null, '', '#batch/review/lots/lot?source=untrusted')
  render(<EvidenceViewer batchId="batch" lotId="lot" evidence={[evidence]} />)
  expect(screen.queryByRole('img')).not.toBeInTheDocument()
  expect(screen.getByText(/link is incomplete or invalid/)).toBeVisible()
  history.replaceState(null, '', '#')
})

test('same-document same-lot navigation follows exact pages and refuses unavailable or malformed links', async () => {
  const path = '#batch/review/lots/lot'
  const first = {
    evidenceId: evidence.id,
    versionId: original.id,
    page: 1,
    previewId: original.pages[0].preview_id,
  }
  history.replaceState(null, '', withEvidence(path, first))
  render(<EvidenceViewer batchId="batch" lotId="lot" evidence={[evidence]} />)
  await act(async () => {
    location.hash = withEvidence(path, {
      ...first,
      page: 2,
      previewId: original.pages[1].preview_id,
    })
  })
  await waitFor(() =>
    expect(screen.getByRole('img')).toHaveAttribute(
      'src',
      expect.stringContaining(original.pages[1].preview_id),
    ),
  )
  await act(async () => {
    location.hash = withEvidence(path, { ...first, previewId: replacement.pages[0].preview_id })
  })
  await waitFor(() => expect(screen.queryByRole('img')).not.toBeInTheDocument())
  expect(screen.getByText(/no replacement has been substituted/)).toBeVisible()
  await act(async () => {
    location.hash = path + '?source=invalid'
  })
  await waitFor(() => expect(screen.getByText(/link is incomplete or invalid/)).toBeVisible())
  await act(async () => {
    location.hash = path
  })
  await waitFor(() =>
    expect(new URLSearchParams(location.hash.split('?')[1]).get('preview')).toBe(
      original.pages[0].preview_id,
    ),
  )
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    expect.stringContaining(original.pages[0].preview_id),
  )
  history.replaceState(null, '', '#')
})

function GuardedEvidence() {
  const { onDirtyChange } = useNavigationGuard()
  useEffect(() => {
    onDirtyChange(true)
  }, [onDirtyChange])
  return <EvidenceViewer batchId="batch" lotId="lot" evidence={[evidence]} />
}

test('same-lot inspection navigation cannot bypass the real application dirty-URL guard', async () => {
  const path = '#batch/review/lots/lot'
  const first = {
    evidenceId: evidence.id,
    versionId: original.id,
    page: 1,
    previewId: original.pages[0].preview_id,
  }
  const protectedHash = withEvidence(path, first)
  history.replaceState(null, '', protectedHash)
  render(<GuardedEvidence />)
  await act(async () => {
    location.hash = withEvidence(path, {
      ...first,
      page: 2,
      previewId: original.pages[1].preview_id,
    })
  })
  await waitFor(() => expect(location.hash).toBe(protectedHash))
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    expect.stringContaining(original.pages[0].preview_id),
  )
  history.replaceState(null, '', '#')
})

test('retained group and evidence notes are readable without replacing source identities', () => {
  const note = {
    id: '80000000-0000-4000-8000-000000000008',
    version: '2',
    text: 'Read the original pencil marking.',
    actor_id: '90000000-0000-4000-8000-000000000009',
    created_at: '2026-11-03T00:00:00Z',
  }
  const groupId = '70000000-0000-4000-8000-000000000007'
  render(
    <EvidenceViewer
      batchId="batch"
      evidence={[{ ...evidence, group_id: groupId, note }]}
      groups={[
        {
          id: groupId,
          label: 'Opened packet',
          note: {
            ...note,
            id: '60000000-0000-4000-8000-000000000006',
            text: 'Do not combine these physical lots.',
          },
        },
      ]}
    />,
  )
  expect(screen.getByText('Read the original pencil marking.')).toBeVisible()
  expect(screen.getByText('Do not combine these physical lots.')).toBeVisible()
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    '/api/v1/batches/batch/media/previews/30000000-0000-4000-8000-000000000003',
  )
  // Note versions are internal and show only in debug mode.
  expect(screen.queryByText(/Version 2/)).toBeNull()
})

test('a uniquely named file is labelled by name and kind, with no identifier inline', async () => {
  render(<EvidenceViewer batchId="batch" evidence={[evidence]} />)
  await userEvent.click(picker('Evidence source and version'))

  expect(listedOptions()).toEqual(['Packing slip · original'])
  expect(listedOptions().join(' ')).not.toMatch(/[0-9a-f]{8}/)
})

test('two files with one name are told apart by number, with identifiers only in debug mode', async () => {
  setDebugMode(true)
  const second: MediaEvidenceDto = {
    ...evidence,
    id: '10000000-0000-4000-8000-0000000000ee',
    versions: [
      {
        ...original,
        id: '20000000-0000-4000-8000-0000000000ee',
        evidence_id: '10000000-0000-4000-8000-0000000000ee',
      },
    ],
  }
  render(<EvidenceViewer batchId="batch" evidence={[evidence, second]} />)
  await userEvent.click(picker('Evidence source and version'))

  expect(listedOptions()).toEqual(['Packing slip (1) · original', 'Packing slip (2) · original'])
  expect(listedOptions().join(' ')).not.toMatch(/[0-9a-f]{8}/)
  expect(screen.getByRole('group', { name: 'Debug: Evidence identities' }).textContent).toMatch(
    /evidence [0-9a-f]{8}/,
  )
})

test('names are numbered across the snapshot it is given, and debug mode pairs each with its identifier', async () => {
  setDebugMode(true)

  const twin = (id: string): MediaEvidenceDto => ({
    ...evidence,
    id: `10000000-0000-4000-8000-0000000000${id}`,
    versions: [
      {
        ...original,
        id: `20000000-0000-4000-8000-0000000000${id}`,
        evidence_id: `10000000-0000-4000-8000-0000000000${id}`,
      },
    ],
  })

  const all = [twin('a1'), twin('b2'), twin('d4')]
  render(
    <EvidenceViewer batchId="batch" evidence={[all[1], all[2]]} labels={mediaDisplayLabels(all)} />,
  )
  await userEvent.click(picker('Evidence source and version'))

  expect(listedOptions()).toEqual(['Packing slip (2) · original', 'Packing slip (3) · original'])
  expect(screen.getByRole('img')).toHaveAccessibleName('Packing slip (2) · original · page 1')
  expect(screen.getByRole('group', { name: 'Debug: Evidence identities' }).textContent).toMatch(
    /Packing slip \(2\) · originalPacking slip · evidence 10000000/,
  )
})

test('the viewer loads the view size, then the full page once zoom and density need it', async () => {
  const photo: MediaVersionDto = {
    ...original,
    id: '70000000-0000-4000-8000-000000000007',
    media_type: 'image/jpeg',
    pages: [
      {
        page: 1,
        width: 4032,
        height: 1008,
        preview_id: '80000000-0000-4000-8000-000000000008',
        sizes: imageSizes(4032, 1008),
      },
    ],
  }
  const ratio = window.devicePixelRatio
  // A 4:1 page on a 900 × 460 stage is fitted 900 px wide.
  const restore = stubLayout(1200, { width: 900, height: 460 })
  const full = '/api/v1/batches/batch/media/previews/80000000-0000-4000-8000-000000000008'
  try {
    const user = userEvent.setup()
    window.devicePixelRatio = 1
    const view = render(
      <EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [photo] }]} />,
    )
    // 900 px at 1× needs no more than the 2048 px view size.
    expect(screen.getByRole('img')).toHaveAttribute('src', `${full}?size=view`)
    expect(screen.getByRole('img').getAttribute('srcset')).not.toContain(`${full} `)
    for (let step = 0; step < 3; step += 1) {
      await user.click(screen.getByRole('button', { name: 'Zoom in' }))
      await settleLibrary()
    }
    // At 250% the image needs 2250 pixels, more than the view size holds.
    expect(screen.getByRole('img')).toHaveAttribute('src', full)
    expect(screen.getByRole('img')).not.toHaveAttribute('srcset')
    view.unmount()

    // On a 3× screen, 900 CSS pixels already need 2700 pixels at 100%.
    window.devicePixelRatio = 3
    render(<EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [photo] }]} />)
    // Measured before the image mounts, so its very first source is already the full page.
    expect(screen.getByRole('img')).toHaveAttribute('src', full)
  } finally {
    window.devicePixelRatio = ratio
    restore()
  }
})

test('the viewer re-decides when it moves to a denser display without resizing', async () => {
  const photo: MediaVersionDto = {
    ...original,
    id: '90000000-0000-4000-8000-000000000009',
    media_type: 'image/jpeg',
    pages: [
      {
        page: 1,
        width: 4032,
        height: 1008,
        preview_id: 'a0000000-0000-4000-8000-00000000000a',
        sizes: imageSizes(4032, 1008),
      },
    ],
  }
  const ratio = window.devicePixelRatio
  const listeners: (() => void)[] = []
  const media = window.matchMedia
  window.matchMedia = (() => ({
    addEventListener: (_: string, listener: () => void) => listeners.push(listener),
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
  const restore = stubLayout(1200, { width: 900, height: 460 })
  const full = '/api/v1/batches/batch/media/previews/a0000000-0000-4000-8000-00000000000a'
  try {
    window.devicePixelRatio = 1
    render(<EvidenceViewer batchId="batch" evidence={[{ ...evidence, versions: [photo] }]} />)
    expect(screen.getByRole('img')).toHaveAttribute('src', `${full}?size=view`)
    window.devicePixelRatio = 3
    act(() => listeners.forEach((listener) => listener()))
    expect(screen.getByRole('img')).toHaveAttribute('src', full)
  } finally {
    window.matchMedia = media
    window.devicePixelRatio = ratio
    restore()
  }
})

/** Stubs the measured sizes: the viewer's root, the stage's size and the sizer's height. */
function stubLayout(root: number, stage: { width: number; height: number }) {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      if (this.matches('[data-evidence-viewer]')) {
        return root
      }
      if (this.matches('[data-viewer-scroller]')) {
        return stage.width
      }
      return 0
    },
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.matches('[data-stage-sizer], [data-viewer-scroller]') ? stage.height : 0
    },
  })
  return () => {
    if (width) {
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', width)
    }
    if (height) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', height)
    }
  }
}

const photoPage = (width: number, height: number): MediaEvidenceDto => ({
  ...evidence,
  versions: [
    {
      ...original,
      media_type: 'image/jpeg',
      pages: [
        {
          page: 1,
          width,
          height,
          preview_id: 'b0000000-0000-4000-8000-00000000000b',
          sizes: imageSizes(width, height),
        },
      ],
    },
  ],
})

test('places the rail beside a portrait page in a wide viewer, and below otherwise', () => {
  const rail = <section aria-label="Observations">rail</section>

  const viewer = () => document.querySelector('[data-evidence-viewer]')

  let restore = stubLayout(680, { width: 340, height: 460 })
  try {
    const view = render(
      <EvidenceViewer batchId="b" evidence={[photoPage(900, 1200)]} rail={rail} />,
    )
    expect(viewer()).toHaveAttribute('data-rail', 'beside')
    view.unmount()
    render(<EvidenceViewer batchId="b" evidence={[photoPage(4032, 3024)]} rail={rail} />)
    expect(viewer()).toHaveAttribute('data-rail', 'below')
    expect(screen.getByRole('region', { name: 'Observations' })).toBeInTheDocument()
  } finally {
    restore()
  }
  restore = stubLayout(480, { width: 480, height: 280 })
  try {
    render(<EvidenceViewer batchId="b" evidence={[photoPage(900, 1200)]} rail={rail} />)
    expect(viewer()).toHaveAttribute('data-rail', 'below')
  } finally {
    restore()
  }
})

test('fits a portrait page whole at Fit and asks for its fitted width', () => {
  const restore = stubLayout(900, { width: 900, height: 460 })
  try {
    render(<EvidenceViewer batchId="b" evidence={[photoPage(3024, 4032)]} />)
    const image = screen.getByRole('img')
    expect(image).toHaveStyle({ width: '345px', height: '460px' })
    expect(image).toHaveAttribute('sizes', '345px')
  } finally {
    restore()
  }
})

test('a fitted portrait page on a 3× screen still loads the view size', () => {
  const ratio = window.devicePixelRatio
  const restore = stubLayout(900, { width: 900, height: 460 })
  try {
    window.devicePixelRatio = 3
    render(<EvidenceViewer batchId="b" evidence={[photoPage(3024, 4032)]} />)
    // 345 px at 3× is 1035 pixels, within the 2048 px view size.
    expect(screen.getByRole('img').getAttribute('src')).toContain('size=view')
  } finally {
    window.devicePixelRatio = ratio
    restore()
  }
})

test('shortens the stage to a strip at full width', () => {
  const restore = stubLayout(900, { width: 900, height: 460 })
  try {
    render(<EvidenceViewer batchId="b" evidence={[photoPage(3600, 400)]} />)
    expect(screen.getByRole('img')).toHaveStyle({ width: '900px', height: '100px' })
    expect(document.querySelector('[data-viewer-stage]')).toHaveStyle({ height: '160px' })
  } finally {
    restore()
  }
})

test('keeps the rail mounted and focused when a page change moves it', () => {
  const restore = stubLayout(680, { width: 340, height: 460 })
  const mixed: MediaEvidenceDto = {
    ...evidence,
    versions: [
      {
        ...original,
        pages: [
          {
            page: 1,
            width: 900,
            height: 1200,
            preview_id: original.pages[0].preview_id,
            sizes: imageSizes(900, 1200),
          },
          {
            page: 2,
            width: 1200,
            height: 900,
            preview_id: original.pages[1].preview_id,
            sizes: imageSizes(1200, 900),
          },
        ],
      },
    ],
  }

  const viewer = () => document.querySelector('[data-evidence-viewer]')

  try {
    render(<EvidenceViewer batchId="b" evidence={[mixed]} rail={<button>Move</button>} />)
    const move = screen.getByRole('button', { name: 'Move' })
    move.focus()
    expect(viewer()).toHaveAttribute('data-rail', 'beside')
    fireEvent.change(screen.getByLabelText('Document page'), { target: { value: '2' } })
    expect(viewer()).toHaveAttribute('data-rail', 'below')
    expect(screen.getByRole('button', { name: 'Move' })).toBe(move)
    expect(move).toHaveFocus()
  } finally {
    restore()
  }
})

test('a resize that moves the rail starts the page again at Fit, label and request included', async () => {
  const observers: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(() => callback([], this as unknown as ResizeObserver))
      }

      observe() {}

      disconnect() {}

      unobserve() {}
    },
  )
  let restore = stubLayout(680, { width: 340, height: 460 })
  try {
    const user = userEvent.setup()
    render(<EvidenceViewer batchId="b" evidence={[photoPage(900, 1200)]} rail={<p>rail</p>} />)
    const viewer = document.querySelector('[data-evidence-viewer]')
    expect(viewer).toHaveAttribute('data-rail', 'beside')
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(screen.getByText('150%')).toBeVisible()
    restore()
    restore = stubLayout(500, { width: 500, height: 460 })
    act(() => observers.forEach((observe) => observe()))
    expect(viewer).toHaveAttribute('data-rail', 'below')
    expect(latestLibrary().state.scale).toBe(1)
    expect(screen.getByText('100%')).toBeVisible()
    expect(screen.getByText('Zoom 100%')).toBeInTheDocument()
  } finally {
    restore()
    vi.unstubAllGlobals()
  }
})

test('a stage that loses its width and gets it back starts the page again at Fit', async () => {
  const observers: (() => void)[] = []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        observers.push(() => callback([], this as unknown as ResizeObserver))
      }

      observe() {}

      disconnect() {}

      unobserve() {}
    },
  )
  let restore = stubLayout(680, { width: 340, height: 460 })

  const resize = (width: number) => {
    restore()
    restore = stubLayout(680, { width, height: 460 })
    act(() => observers.forEach((observe) => observe()))
  }

  try {
    const user = userEvent.setup()
    render(<EvidenceViewer batchId="b" evidence={[photoPage(900, 1200)]} rail={<p>rail</p>} />)
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(screen.getByText('150%')).toBeVisible()
    resize(0)
    resize(340)
    await settleLibrary()
    expect(document.querySelector('[data-evidence-viewer]')).toHaveAttribute('data-rail', 'beside')
    expect(latestLibrary().state.scale).toBe(1)
    expect(screen.getByText('100%')).toBeVisible()
  } finally {
    restore()
    vi.unstubAllGlobals()
  }
})

test('opens on a given version', () => {
  const crop = { ...replacement, kind: 'derived' as const }
  render(
    <EvidenceViewer
      batchId="b"
      evidence={[{ ...evidence, versions: [original, crop] }]}
      initialVersionId={crop.id}
    />,
  )
  expect(screen.getByRole('img')).toHaveAttribute(
    'src',
    expect.stringContaining('60000000-0000-4000-8000-000000000006'),
  )
})

test('opens another page afresh at Fit, not where the last page was', async () => {
  const restore = stubLayout(680, { width: 340, height: 460 })
  try {
    const user = userEvent.setup()
    render(<EvidenceViewer batchId="b" evidence={[evidence]} />)
    expect(latestLibrary().props.initialPositionY).toBeUndefined()
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    const first = latestLibrary()
    fireEvent.change(screen.getByLabelText('Document page'), { target: { value: '2' } })
    expect(latestLibrary()).not.toBe(first)
    expect(latestLibrary().state.scale).toBe(1)
    expect(screen.getByText('100%')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Fit' })).toBeDisabled()
  } finally {
    restore()
  }
})

test('going back to a zoomed page shows it afresh at Fit, label and request included', async () => {
  const restore = stubLayout(680, { width: 340, height: 460 })
  try {
    const user = userEvent.setup()
    render(<EvidenceViewer batchId="b" evidence={[evidence]} />)
    const fitSizes = screen.getByRole('img').getAttribute('sizes')
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(screen.getByText('200%')).toBeVisible()
    fireEvent.change(screen.getByLabelText('Document page'), { target: { value: '2' } })
    fireEvent.change(screen.getByLabelText('Document page'), { target: { value: '1' } })
    expect(latestLibrary().state.scale).toBe(1)
    expect(screen.getByText('100%')).toBeVisible()
    expect(screen.getByText('Zoom 100%')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Fit' })).toBeDisabled()
    expect(screen.getByRole('img').getAttribute('sizes')).toBe(fitSizes)
  } finally {
    restore()
  }
})

test('the image area’s focus ring is the stage’s photo ring, drawn inside the stage', () => {
  render(<EvidenceViewer batchId="b" evidence={[evidence]} />)
  const scroller = screen.getByRole('group', { name: STAGE_LABEL })
  const stage = scroller.closest<HTMLElement>('[data-viewer-stage]')!
  const rules = [...document.styleSheets]
    .flatMap((sheet) => [...sheet.cssRules])
    .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
  const focus = ':has([data-viewer-scroller]:focus-visible)::after'
  const ring = rules.find(
    (rule) =>
      rule.selectorText.endsWith(focus) && stage.matches(rule.selectorText.slice(0, -focus.length)),
  )

  // Photo-fg between photo-stage bands reads on any picture; the stage clips anything outside.
  expect(ring?.style.border).toContain('var(--photo-fg)')
  expect(ring?.style.boxShadow).toContain('var(--photo-stage)')
  expect(
    rules.some(
      (rule) =>
        rule.selectorText.endsWith(':focus-visible') &&
        scroller.matches(rule.selectorText.slice(0, -':focus-visible'.length)) &&
        rule.style.outline === 'none',
    ),
  ).toBe(true)
})

/** Ctrl+wheel events far apart in time, so each starts its own gesture. */
let wheelClock = 1_000_000

function ctrlWheelOver(target: Element, deltaY: number) {
  wheelClock += 1000
  const event = new WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    ctrlKey: true,
    deltaY,
    clientX: 450,
    clientY: 200,
  })
  Object.defineProperty(event, 'timeStamp', { value: wheelClock })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

/** The wheel travel, in pixels, that multiplies the zoom by `factor`. */
function travelFor(factor: number) {
  return (-Math.log(factor) * 100) / Math.log(1.2)
}

function viewerScroller() {
  return screen.getByRole('group', { name: STAGE_LABEL })
}

test('ctrl+wheel zooms the image, and keeps working after a page change', async () => {
  const restore = stubLayout(1200, { width: 900, height: 460 })
  try {
    render(<EvidenceViewer batchId="b" evidence={[evidence]} />)
    const event = ctrlWheelOver(screen.getByRole('img'), travelFor(1.5))
    expect(event.defaultPrevented).toBe(true)
    await settleLibrary(250)
    expect(screen.getByText('150%')).toBeVisible()
    expect(latestLibrary().state.scale).toBeCloseTo(1.5, 6)

    fireEvent.change(screen.getByLabelText('Document page'), { target: { value: '2' } })
    expect(screen.getByText('100%')).toBeVisible()
    ctrlWheelOver(screen.getByRole('img'), travelFor(1.2))
    await settleLibrary(250)
    expect(screen.getByText('120%')).toBeVisible()
  } finally {
    restore()
  }
})

test('the image is requested at the settled zoom, and the buttons step from a wheel zoom', async () => {
  const restore = stubLayout(1200, { width: 900, height: 460 })
  try {
    const user = userEvent.setup()
    render(<EvidenceViewer batchId="b" evidence={[photoPage(4032, 1008)]} />)
    ctrlWheelOver(screen.getByRole('img'), travelFor(1.72))
    // Shown as it zooms, but the request waits for the zoom to settle.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40))
      latestLibrary().finish()
    })
    expect(screen.getByText('172%')).toBeVisible()
    expect(screen.getByRole('img')).toHaveAttribute('sizes', '900px')
    expect(screen.getByText('Zoom 100%')).toBeInTheDocument()
    await settleLibrary(250)
    // 900 px fitted, requested at 2× once settled at 1.72×.
    expect(screen.getByRole('img')).toHaveAttribute('sizes', '1800px')
    expect(screen.getByText('Zoom 172%')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Zoom in' }))
    await settleLibrary()
    expect(screen.getByText('200%')).toBeVisible()
    ctrlWheelOver(screen.getByRole('img'), travelFor(1.72 / 2))
    await settleLibrary(250)
    await user.click(screen.getByRole('button', { name: 'Zoom out' }))
    await settleLibrary()
    expect(screen.getByText('150%')).toBeVisible()
  } finally {
    restore()
  }
})

test('a document starts at its top, and Fit is offered whenever it has left there, even at 100%', async () => {
  const restore = stubLayout(1200, { width: 900, height: 460 })
  try {
    const user = userEvent.setup()
    render(<EvidenceViewer batchId="b" evidence={[photoPage(900, 2400)]} />)
    expect(latestLibrary().props.initialPositionY).toBe('top')
    expect(screen.getByRole('button', { name: 'Fit' })).toBeDisabled()
    // A document taller than the stage, panned down by the library at 100%.
    act(() => {
      latestLibrary().move({ scale: 1, positionX: 0, positionY: -200 })
    })
    expect(screen.getByText('100%')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Fit' }))
    expect(latestLibrary().lastCall?.kind).toBe('resetTransform')
    await settleLibrary(250)
    expect(screen.getByRole('button', { name: 'Fit' })).toBeDisabled()
  } finally {
    restore()
  }
})

test('a document page shorter than the stage starts centred, not at its top', () => {
  const restore = stubLayout(1200, { width: 200, height: 460 })
  try {
    render(<EvidenceViewer batchId="b" evidence={[photoPage(900, 1600)]} />)
    expect(latestLibrary().props.initialPositionY).toBeUndefined()
  } finally {
    restore()
  }
})

test('the image is never dragged as an image', () => {
  const restore = stubLayout(1200, { width: 900, height: 460 })
  try {
    render(<EvidenceViewer batchId="b" evidence={[evidence]} />)
    expect(screen.getByRole('img')).toHaveAttribute('draggable', 'false')
    expect(viewerScroller()).toBeInTheDocument()
  } finally {
    restore()
  }
})
