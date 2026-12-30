import type { BatchRecordDto, CaptureSnapshotDto } from '@invimport/contracts'
import { Link, Small } from '#/components/ui'
import { processingStepFor, sessionPageHref } from '#/navigation/batch-route'
import { keptWords } from '#/processing/kept-output'
import { STEP_LABELS } from '#/records/model'

type Props = {
  batchId: string
  lots: readonly Pick<CaptureSnapshotDto['lots'][number], 'id' | 'label'>[]
  outputs: BatchRecordDto['kept_outputs']
}

/** The source line of each output a record's values come from that its session kept. */
export function KeptOutputs({ batchId, lots, outputs = [] }: Props) {
  const labelOf = (lotId: string) => lots.find(({ id }) => id === lotId)?.label ?? 'another lot'

  return outputs.map((output) => (
    <Small key={output.proposal_id} role="note">
      {STEP_LABELS[output.step]} kept some of these values from{' '}
      <Link href={sessionPageHref(batchId, processingStepFor(output.step), output.job_id, null)}>
        its earlier output for {labelOf(output.lot_id)}
      </Link>
      . {keptWords(output)}
    </Small>
  ))
}
