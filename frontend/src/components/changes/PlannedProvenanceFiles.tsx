import styled from 'styled-components'
import type { ManualPreviewDto } from '@invimport/contracts'
import { PROMISES } from '#/changes/promises'
import { plannedFiles } from '#/changes/provenance-files'
import { Small, Summary } from '#/components/ui'
import { color, space } from '#/theme/generated/tokens'

/** The provenance files a preparation can attach, and what they hold. */
export function PlannedProvenanceFiles({
  counts,
}: {
  counts: ManualPreviewDto['record_file_counts']
}) {
  const planned = plannedFiles(counts)
  if (!planned) {
    return null
  }
  return (
    <Block>
      <span>{planned.line}</span>
      <details>
        <Summary>What a provenance file holds</Summary>
        <Facts>
          {planned.kinds && <Small>{planned.kinds}</Small>}
          <Small>
            It is a JSON file that says what the round did to the record: each step and how it
            ended, and each value sent, stock notes included. Where they are known, it gives who set
            each value (you, an agent or the app), its sources, and the names of the photos and
            documents behind it.
          </Small>
          <Small>
            It leaves out the photos and documents themselves, lot and evidence notes,
            transcriptions and messages. Anyone who can open the record in InvenTree can read it.
          </Small>
          <Small>{PROMISES.provenance_sent()}</Small>
        </Facts>
      </details>
    </Block>
  )
}

const Block = styled.div`
  margin-top: ${space[6]};
  padding-top: ${space[6]};
  border-top: 1px solid ${color.line};
`
const Facts = styled.div`
  display: grid;
  gap: ${space[4]};
`
