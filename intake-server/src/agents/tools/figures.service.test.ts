import { VIEW_MARK_UNITS } from '@invimport/contracts/media'
import { validate, type QuestionFigureDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { resolveFigures } from './figures.service.ts'

describe('the pictures a question shows', () => {
  const [BATCH, EVIDENCE, VERSION] = [testId('b', 1), testId('e', 1), testId('7', 1)]
  const SHA = 'a'.repeat(64)

  /** The version as stored, with a 400 by 300 preview of the page asked for. */
  const stored = {
    id: VERSION,
    evidence_id: EVIDENCE,
    sha256: SHA,
    removed: false,
    preview_width: 400,
    preview_height: 300,
  }

  const region = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })

  function figure(more: Partial<QuestionFigureDto> = {}, shown = region(0, 0, 400, 300)) {
    const value: QuestionFigureDto = {
      source: { kind: 'evidence_page', evidence_id: EVIDENCE, version_id: VERSION, page: 1 },
      view: { region: shown, quarter_turns: 0, straighten_millidegrees: 0 },
      caption: 'The label',
      why: 'It shows the count.',
      ...more,
    }
    validate('SessionAskArgsV2', {
      schema_version: 'bench-intake-question/2',
      subject_id: null,
      reason: 'The label is torn.',
      fields: ['quantity'],
      steps: [{ id: 'count', prompt: 'How many?', assumption: 'Ten.', answer: { kind: 'number' } }],
      figures: [value],
    })

    return value
  }

  const marked = (geometry: ReturnType<typeof region>) =>
    figure({ marks: [{ kind: 'box', geometry }] })

  async function resolve(
    figures: QuestionFigureDto[],
    { row = stored, delivered = true, pages = [1] }: Partial<Given> = {},
  ) {
    const { pool } = fakePool([
      { match: 'public.media_version v', reply: () => (row ? [row] : []) },
    ])

    return resolveFigures(await pool.connect(), BATCH, figures, {
      delivered: (source) => delivered && source.kind === 'media_version' && source.sha256 === SHA,
      pages: (id) => new Set(id === VERSION ? pages : []),
    })
  }

  type Given = { row: object | null; delivered: boolean; pages: number[] }

  async function refused(shown: QuestionFigureDto, given: Partial<Given> = {}) {
    const result = await resolve([shown], given)

    return 'refusal' in result
      ? { code: result.refusal.code, path: result.refusal.issue.path }
      : undefined
  }

  test('a figure the session was given is shown with the view it asked for', async () => {
    const shown = figure({}, region(10, 20, 100, 50))
    assert.deepEqual(await resolve([shown]), {
      figures: [
        {
          figure: shown,
          recipe: {
            version: 'bench-intake-view/1',
            source_version_id: VERSION,
            source_digest: SHA,
            page: 1,
            page_width: 400,
            page_height: 300,
            view: shown.view,
          },
        },
      ],
    })
  })

  test('evidence of another batch, or named wrongly, is refused', async () => {
    const outside = { code: 'source_not_delivered', path: '/figures/0/source' }
    assert.deepEqual(await refused(figure(), { row: null }), outside)
    const other = { ...stored, evidence_id: testId('e', 2) }
    assert.deepEqual(await refused(figure(), { row: other }), outside)
  })

  test('a version or page this session never fetched is refused', async () => {
    assert.deepEqual(await refused(figure(), { delivered: false }), {
      code: 'source_not_delivered',
      path: '/figures/0/source/version_id',
    })
    assert.deepEqual(await refused(figure(), { pages: [2] }), {
      code: 'source_not_delivered',
      path: '/figures/0/source/page',
    })
  })

  test('a removed photo, or a page the version doesn’t have, is refused', async () => {
    assert.deepEqual(await refused(figure(), { row: { ...stored, removed: true } }), {
      code: 'media_evidence_removed',
      path: '/figures/0/source',
    })
    const pageless = { ...stored, preview_width: null, preview_height: null }
    assert.deepEqual(await refused(figure(), { row: pageless }), {
      code: 'validation_failed',
      path: '/figures/0/source/page',
    })
  })

  test('a region may reach the preview’s edges but not pass them', async () => {
    assert.isUndefined(await refused(figure({}, region(300, 200, 100, 100))))
    for (const past of [region(301, 200, 100, 100), region(300, 201, 100, 100)]) {
      assert.deepEqual(await refused(figure({}, past)), {
        code: 'validation_failed',
        path: '/figures/0/view/region',
      })
    }
  })

  test('a mark may reach the picture’s edge but not pass it', async () => {
    const edge = VIEW_MARK_UNITS - 100
    assert.isUndefined(await refused(marked(region(edge, edge, 100, 100))))
    for (const past of [region(edge + 1, 0, 100, 100), region(0, edge + 1, 100, 100)]) {
      assert.deepEqual(await refused(marked(past)), {
        code: 'validation_failed',
        path: '/figures/0/marks/0/geometry',
      })
    }
  })

  test('the first bad figure is the one named', async () => {
    const result = await resolve([
      figure(),
      figure({}, region(0, 0, 401, 300)),
      marked(region(9999, 0, 9999, 1)),
    ])
    assert.isTrue('refusal' in result && result.refusal.issue.path === '/figures/1/view/region')
    assert.isTrue('refusal' in result && result.refusal.message.startsWith('Figure 2: '))
  })
})
