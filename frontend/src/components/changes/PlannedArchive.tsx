import styled from 'styled-components'
import type { ManualEvidenceArchiveDto } from '@invimport/contracts'
import { plannedArchive } from '#/changes/evidence-archive'
import { Small } from '#/components/ui'
import { CheckboxLabel, HeldCheckbox } from '#/forms'
import { color, space } from '#/theme/generated/tokens'
import { LeftOutFiles } from './LeftOutFiles'

type Props = {
  archive: ManualEvidenceArchiveDto
  disabled: boolean
  /** Prepares the same lots again, with or without the zip. */
  onAttaches: (attaches: boolean) => void
}

/** Whether the order gets a zip of the batch's photos and documents, and what goes in it. */
export function PlannedArchive({ archive, disabled, onAttaches }: Props) {
  return (
    <Block>
      <CheckboxLabel>
        <HeldCheckbox checked={archive.chosen} held={disabled} onChange={onAttaches} />
        Attach the batch’s photos and documents to the order
      </CheckboxLabel>
      <Small>{plannedArchive(archive)}</Small>
      {archive.chosen && <LeftOutFiles files={archive.left_out} />}
    </Block>
  )
}

const Block = styled.div`
  display: grid;
  gap: ${space[4]};
  margin-top: ${space[6]};
  padding-top: ${space[6]};
  border-top: 1px solid ${color.line};
`
