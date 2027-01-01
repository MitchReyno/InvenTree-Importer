import styled from 'styled-components'
import type { ManualEvidenceArchiveDto } from '@invimport/contracts'
import { mebibytes } from '#/changes/evidence-archive'
import { Small, Summary } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

const TITLE = 'Left out to fit InvenTree’s upload limit'

/** The photos and documents an order's zip has no room for, by their names in it. */
export function LeftOutFiles({ files }: { files: ManualEvidenceArchiveDto['left_out'] }) {
  if (!files.length) {
    return null
  }
  return (
    <details>
      <Summary>
        {TITLE} · {files.length}
      </Summary>
      <Files aria-label={TITLE}>
        {files.map(({ name, byte_size: size }) => (
          <li key={name}>
            {name} <Small as="span">{mebibytes(size)}</Small>
          </li>
        ))}
      </Files>
    </details>
  )
}

const Files = styled.ul`
  margin: ${space[2]} 0 0;
  padding-left: ${space[6]};
  overflow-wrap: anywhere;
`
