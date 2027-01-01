import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { FigureRow } from '#/processing/model.ts'
import { figureState, questionFigureStatesForQuestions } from './question-figures.service.ts'

const question = (n: number) => testId('5', n)
const figure = (n: number, index: number, change: Partial<FigureRow> = {}): FigureRow => ({
  question_id: question(n),
  figure_index: index,
  render_state: 'ready',
  removed: false,
  document: false,
  label: `Photo ${n}`,
  page_width: 640,
  page_height: 480,
  ...change,
})

async function read(ids: string[], held: FigureRow[] = []) {
  const { pool, queries } = fakePool([
    {
      match: 'FROM public.processing_question_figure f',
      reply: ([chunk]) => held.filter((row) => (chunk as string[]).includes(row.question_id)),
    },
  ])
  const states = await questionFigureStatesForQuestions(await pool.connect(), ids)
  return { states, asked: queries.map(({ values }) => (values[0] as string[]).length) }
}

describe('question-figures.service', () => {
  test('each question has its figures by number', async () => {
    const { states } = await read(
      [question(1), question(2), question(3)],
      [figure(1, 1), figure(2, 1, { document: true }), figure(1, 2, { render_state: 'queued' })],
    )

    const shown = { evidence_label: 'Photo 1', document: false, page_width: 640, page_height: 480 }
    assert.deepEqual([...states.keys()], [question(1), question(2)])
    assert.deepEqual(
      [...states.get(question(1))!],
      [
        [1, { ...shown, state: 'ready' }],
        [2, { ...shown, state: 'preparing' }],
      ],
    )
    assert.isTrue(states.get(question(2))!.get(1)!.document)
  })

  test('they are read a hundred questions at a time, and not at all for none', async () => {
    const ids = Array.from({ length: 201 }, (_, n) => question(n + 1))

    const { states, asked } = await read(ids, [figure(1, 1), figure(100, 1), figure(201, 1)])

    assert.deepEqual(asked, [100, 100, 1])
    assert.deepEqual([...states.keys()], [question(1), question(100), question(201)])
    assert.deepEqual((await read([])).asked, [])
  })

  test('a figure is removed first, then as its render stands', () => {
    assert.strictEqual(figureState(true, 'ready'), 'removed')
    assert.strictEqual(figureState(false, 'queued'), 'preparing')
    assert.strictEqual(figureState(false, 'ready'), 'ready')
    assert.strictEqual(figureState(false, 'failed'), 'failed')
    assert.strictEqual(figureState(false, null), 'failed')
  })
})
