import styled from 'styled-components'
import type { Standing } from '#/queries/standing'
import { color, typeVar } from '#/theme/generated/tokens'

/** Says once, beside a group's heading, that its values are being read again or can't be. */
export function StandingNote({ standing }: { standing: Standing }) {
  if (standing === 'current') {
    return null
  }

  return <Note>{standing === 'updating' ? 'Updating…' : 'Status unavailable'}</Note>
}

const Note = styled.span`
  color: ${color.muted};
  font-size: ${typeVar.small.size};
`
