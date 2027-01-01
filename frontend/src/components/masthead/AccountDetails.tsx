import { useState } from 'react'
import styled from 'styled-components'
import { SignOutDialog } from '#/components/access/SignOutDialog'
import { Button, Small } from '#/components/ui'
import { useAccessControl } from '#/context'
import { space } from '#/theme/generated/tokens'

/** Who is signed in, for how long, and signing out; it asks first when that would lose edits. */
export function AccountDetails({ onDone }: { onDone: () => void }) {
  const access = useAccessControl()
  const [asking, setAsking] = useState(false)
  if (!access) {
    return null
  }
  const { page, signOut, signOutState, unsaved } = access
  const ended = page.answer?.status === 'sign_in_required'

  function choose() {
    if (unsaved()) {
      setAsking(true)
    } else {
      signOut()
    }
  }

  return (
    <Details>
      <strong>{ended ? 'Your session has ended' : 'Signed in with InvenTree'}</strong>
      {!ended && <Small>Ends after 12 hours without use.</Small>}
      <Button busy={signOutState === 'busy'} onClick={choose}>
        Sign out
      </Button>
      {signOutState === 'failed' && <Small role="alert">Sign-out didn’t work. Try again.</Small>}
      {asking && (
        <SignOutDialog
          onKeep={() => {
            setAsking(false)
            onDone()
          }}
        />
      )}
    </Details>
  )
}

const Details = styled.div`
  display: grid;
  justify-items: start;
  gap: ${space[3]};
  padding: ${space[4]} ${space[5]};
`
