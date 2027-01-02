import { caseNamed } from './inventree-recordings.ts'
import { mediaManifestDigest } from '#/review/media/media-plan.ts'
import { effectsRun } from './effects-run.ts'
import { dispatchRow, fakeManualRun } from './fake-manual-run.ts'
import type { Row } from './fake-tables.ts'
import { newRecordsPlan } from './new-records-plan.ts'

/** What InvenTree answers a note it doesn't take. */
const REFUSED = caseNamed('stock_create_currency_unsupported').response

/**
 * A manual run that added two stock items and then had each one's note refused, which no round can
 * send again. `answers` holds what was said by hand of it, as `manual_hand_record` keeps it.
 */
export async function refusedNoteRound() {
  const { plan: planned } = newRecordsPlan({
    makes: 'stock',
    photographed: false,
    details: { notes: 'From the blue drawer' },
  })
  // As `fakeManualRun` retains a plan: the batch has no photos, and its source's key is its ID.
  const plan = {
    ...planned,
    sourceId: planned.originalSourceKey,
    evidence: [],
    mediaInputsDigest: mediaManifestDigest(new Map()),
  }
  const applied = await effectsRun(plan, ([method, kind]) =>
    method === 'sendSupported' && kind === 'stock_note' ? REFUSED : undefined,
  )
  await applied.apply()
  applied.tables.executor_guard![0]!.active_run = null
  const answers: Row[] = []
  const run = fakeManualRun({
    plan,
    dispatches: [dispatchRow({ state: 'finished' })],
    tables: Object.fromEntries(
      Object.entries(applied.tables).filter(([name]) => name.startsWith('executor_')),
    ),
    routes: [
      // `readChoices`: the lots use no Part of the batch, and chose nothing else.
      {
        match: 'SELECT id, part_subject_id FROM public.capture_lot',
        reply: ([, lots]) => (lots as string[]).map((id) => ({ id, part_subject_id: null })),
      },
      { match: "choice.value->'value'->>'pk' AS part_pk", reply: () => [] },
      { match: 'attachment_selection', reply: () => [] },
      { match: 'media_image_selection', reply: () => [] },
      {
        match: 'FROM public.manual_hand_record',
        reply: ([runId, keys]) =>
          (keys as string[]).flatMap(
            (key) =>
              answers.findLast((row) => row.run_id === runId && row.change_key === key) ?? [],
          ),
      },
      {
        match: 'INSERT INTO public.manual_hand_record',
        reply: ([id, run_id, change_key, sequence, answer, actor_id]) => {
          answers.push({
            ...{ id, run_id, change_key, sequence, answer, actor_id },
            created_at: new Date(),
          })
          return []
        },
      },
    ],
  })
  const notes = plan.effects.filter(({ kind }) => kind === 'stock_note')
  const [noteKey, otherNoteKey] = notes.map(({ operationKey }) => operationKey) as [string, string]
  return { ...run, answers, noteKey, otherNoteKey }
}
