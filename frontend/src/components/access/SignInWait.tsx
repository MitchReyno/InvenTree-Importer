import styled from 'styled-components'
import { Spinner } from '#/components/ui/Loading'
import { space, typeVar } from '#/theme/generated/tokens'

/** Shown while InvenTree's tab has the next step; the page carries on by itself afterwards. */
export function SignInWait() {
  return (
    <Wait role="status">
      <Spinner size={16} />
      Waiting for you to sign in…
    </Wait>
  )
}

const Wait = styled.p`
  display: flex;
  align-items: center;
  gap: ${space[4]};
  margin: 0;
  font-weight: ${typeVar.bodyStrong.weight};
`
