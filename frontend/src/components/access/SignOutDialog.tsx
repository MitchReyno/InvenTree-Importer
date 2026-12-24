import { useId } from 'react'
import styled from 'styled-components'
import { Button, ModalFrame, ModalTitle, Paragraph } from '#/components/ui'
import { useAccessControl } from '#/context'
import { space, type } from '#/theme/generated/tokens'

/** Asked only when signing out would lose unsaved edits. */
export function SignOutDialog({ onKeep }: { onKeep: () => void }) {
  const access = useAccessControl()
  const titleId = useId()
  const busy = access?.signOutState === 'busy'

  return (
    <ModalFrame onClose={onKeep} closeDisabled={busy} labelledBy={titleId}>
      <Title id={titleId}>Sign out and lose your unsaved edits?</Title>
      <Paragraph>You have changes you haven’t saved. Runs already started carry on.</Paragraph>
      {access?.signOutState === 'failed' && (
        <Paragraph role="alert">Sign-out didn’t work. Your edits are still here.</Paragraph>
      )}
      <Actions>
        <Button disabled={busy} onClick={onKeep}>
          Keep working
        </Button>
        <Button variant="warn" busy={busy} onClick={() => access?.signOut()}>
          Sign out and discard
        </Button>
      </Actions>
    </ModalFrame>
  )
}

const Title = styled(ModalTitle)`
  margin: 0;
  ${type.h2}
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: ${space[4]};
`
