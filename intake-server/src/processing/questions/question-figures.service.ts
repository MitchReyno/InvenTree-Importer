import type { PoolClient } from 'pg'
import type { ProcessingQuestionFigureDto } from '@invimport/contracts'
import { selectQuestionFigures } from './question-details.repository.ts'
import { FigureRow } from '#/processing/model.ts'

export type FigureState = Pick<
  ProcessingQuestionFigureDto,
  'state' | 'evidence_label' | 'document' | 'page_width' | 'page_height'
>
/** Each question's figures by question ID, then by 1-based figure index. */
export type FigureStates = Map<string, Map<number, FigureState>>

const FIGURE_QUERY_CHUNK_SIZE = 100

function collectFigureStates(rows: readonly FigureRow[], states: FigureStates) {
  for (const row of rows) {
    const figures = states.get(row.question_id) ?? new Map<number, FigureState>()
    figures.set(row.figure_index, {
      state: figureState(row.removed, row.render_state),
      evidence_label: row.label,
      document: row.document,
      page_width: row.page_width,
      page_height: row.page_height,
    })
    states.set(row.question_id, figures)
  }
}

/**
 * Batched figure lookup for a set of question IDs in bounded chunks; performs zero queries
 * when `questionIds` is empty.
 */
export async function questionFigureStatesForQuestions(
  client: PoolClient,
  questionIds: readonly string[],
): Promise<FigureStates> {
  const states: FigureStates = new Map()
  if (!questionIds.length) {
    return states
  }
  for (let start = 0; start < questionIds.length; start += FIGURE_QUERY_CHUNK_SIZE) {
    const chunk = questionIds.slice(start, start + FIGURE_QUERY_CHUNK_SIZE)
    const rows = await selectQuestionFigures(client, chunk)
    collectFigureStates(rows.rows, states)
  }
  return states
}

export function figureState(
  removed: boolean,
  render: 'queued' | 'ready' | 'failed' | null,
): ProcessingQuestionFigureDto['state'] {
  if (removed) {
    return 'removed'
  }
  if (render === 'queued') {
    return 'preparing'
  }
  if (render === 'ready') {
    return 'ready'
  }
  return 'failed'
}
