import type { ReactNode } from 'react'
import styled from 'styled-components'
import type { AgentCredentialMethod, AgentProviderId } from '@invimport/contracts'
import { Button, StickyFooter } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { color, space } from '#/theme/generated/tokens'
import { problemAnchorId } from './FieldMark'
import { credentialNoun, type CredentialKey } from './page-draft'
import { PROVIDER_LABEL } from './provider-form'

function counted(count: number, one: string, many: string) {
  return count === 1 ? `1 ${one}` : `${count} ${many}`
}

function show(target: HTMLElement | null) {
  target?.scrollIntoView?.({ block: 'center' })
  target?.focus()
}

function heldName(key: CredentialKey) {
  const [, provider, method] = key.split('.') as [string, AgentProviderId, AgentCredentialMethod]

  return `${PROVIDER_LABEL[provider]}’s new ${credentialNoun(provider, method)}`
}

/**
 * The Agents page's one Save, pinned to the bottom of the window while the draft holds unsaved
 * changes or a save's outcome is still open. It counts and names the changes, and reports what
 * the last Save did.
 */
export function PageSaveBar() {
  const page = useAgentsPageDraft()
  const { changes, problems, status, busy } = page
  // A refused page whose problems have all been fixed reads as an ordinary draft again.
  const refused = status.kind === 'invalid' && problems.length > 0
  const settled = status.kind === 'idle' || (status.kind === 'invalid' && !refused)
  if (changes.length === 0 && settled && !page.unsettled) {
    return null
  }

  const discard = (
    <Button disabled={busy} onClick={page.discard}>
      Discard
    </Button>
  )
  const save = (
    <Button variant="primary" disabled={busy} onClick={page.save}>
      Save changes
    </Button>
  )
  let summary: ReactNode
  let actions: ReactNode
  let urgent = true
  const firstProblem = problems[0]

  if (page.changedElsewhere) {
    return (
      <StickyFooter
        label="Unsaved changes"
        span="window"
        summary={
          <Summary role="alert">
            <b>These settings were changed in another tab or window</b>
            <Detail>
              Reload to continue. Your {counted(changes.length, 'edit stays', 'edits stay')} on
              screen until you do, so you can copy {changes.length === 1 ? 'it' : 'them'}. Reload
              discards {changes.length === 1 ? 'it' : 'them'} and releases any checked credential.
            </Detail>
          </Summary>
        }
        primary={
          <Actions>
            <Button
              variant="primary"
              disabledReason="These settings were changed in another tab or window."
              reasonDisplay="quiet"
            >
              Save changes
            </Button>
            <Button variant="primary" disabled={busy} onClick={page.reload}>
              Reload
            </Button>
          </Actions>
        }
      />
    )
  }

  switch (status.kind) {
    case 'saving':
      urgent = false
      summary = <b>Saving…</b>
      actions = (
        <>
          {discard}
          <Button variant="primary" disabled>
            Saving…
          </Button>
        </>
      )
      break
    case 'failed':
      summary = (
        <>
          <b>Couldn’t save. Nothing was changed.</b>
          <Detail>Your edits are still here.</Detail>
        </>
      )
      actions = (
        <>
          {discard}
          <Button variant="primary" onClick={page.tryAgain}>
            Try again
          </Button>
        </>
      )
      break
    case 'unconfirmed':
      summary = (
        <>
          <b>Couldn’t confirm the save.</b>
          <Detail>
            It may have saved. Try again settles that same save and never saves twice; edits made
            since are kept.
          </Detail>
        </>
      )
      actions = (
        <Button variant="primary" onClick={page.tryAgain}>
          Try again
        </Button>
      )
      break
    case 'unprovable':
      summary = (
        <>
          <b>This save can no longer be confirmed.</b>
          <Detail>Reload shows what is saved; nothing is sent again.</Detail>
        </>
      )
      actions = (
        <Button variant="primary" onClick={page.reload}>
          Reload
        </Button>
      )
      break
    case 'savedUnread':
      summary = (
        <>
          <b>Saved.</b>
          <Detail>The saved settings couldn’t be read just now.</Detail>
        </>
      )
      actions = (
        <Button variant="primary" onClick={page.reload}>
          Reload
        </Button>
      )
      break
    case 'expired':
      summary = (
        <>
          <b>{heldName(status.key)} wasn’t saved in time</b>
          <Detail>
            A checked credential is held for an hour. Add it again to save it; your other edits are
            still here.
          </Detail>
        </>
      )
      actions = (
        <>
          {discard}
          {status.canSaveRest && (
            <Button variant="primary" onClick={page.saveRest}>
              Save the rest
            </Button>
          )}
        </>
      )
      break
    case 'idle':
    case 'invalid':
      if (refused) {
        summary = (
          <>
            <b>Can’t save: {counted(problems.length, 'problem', 'problems')}</b>
            <Detail>
              {problems.length === 1 && firstProblem?.code === 'no_provider'
                ? firstProblem.text
                : 'Your changes are kept. Each problem is marked where it is.'}
            </Detail>
          </>
        )
        actions = (
          <>
            {firstProblem && firstProblem.key !== 'providers' && (
              <Button
                onClick={() => show(document.getElementById(problemAnchorId(firstProblem.key)))}
              >
                Show first problem
              </Button>
            )}
            {discard}
            {save}
          </>
        )
      } else {
        urgent = false
        summary = (
          <>
            <b>{counted(changes.length, 'unsaved change', 'unsaved changes')}</b>
            <Detail>{changes.map((change) => change.label).join(', ')}</Detail>
          </>
        )
        actions = (
          <>
            {discard}
            {save}
          </>
        )
      }
  }

  return (
    <StickyFooter
      label="Unsaved changes"
      span="window"
      summary={<Summary role={urgent ? 'alert' : 'status'}>{summary}</Summary>}
      primary={<Actions>{actions}</Actions>}
    />
  )
}

const Summary = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: ${space[2]} ${space[4]};
`

const Detail = styled.span`
  color: ${color.muted};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
`
