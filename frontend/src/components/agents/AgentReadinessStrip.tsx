import { useQuery } from '@tanstack/react-query'
import { useRef, type MouseEvent } from 'react'
import styled from 'styled-components'
import type { agentsClient } from '@invimport/contracts/client'
import {
  AGENT_READINESS_REFRESH_MS,
  agentReadinessKey,
  READINESS_FIX_HASH,
  readinessLine,
} from '#/agents/agent-readiness'
import { scrollToSubsection } from '#/components/settings/agents/AgentSubsection'
import { linkTouchArea, media } from '#/components/ui'
import { useServerScope } from '#/context'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'

type ReadinessClient = Pick<ReturnType<typeof agentsClient>, 'readiness'>

type Props = {
  client: ReadinessClient
  /** The link was followed while the address already named Providers. */
  onProvidersReopened?: () => void
}

/**
 * Under the masthead on every page: no provider can run agents, or the default provider can't.
 * It can't be dismissed, and goes when a later read says its cause is fixed.
 */
export function AgentReadinessStrip({ client, onProvidersReopened }: Props) {
  const scope = useServerScope()
  const earlier = useRef<Promise<void>>(Promise.resolve())
  const readiness = useQuery({
    queryKey: agentReadinessKey(scope),
    queryFn: async ({ signal }) => {
      // One request at a time, and none aborted: the server finishes a request the browser gave
      // up on, and on a VM a second one meanwhile gets no key status and would answer too well.
      await earlier.current
      signal.throwIfAborted()
      const request = client.readiness()
      earlier.current = request.then(
        () => undefined,
        () => undefined,
      )
      return request
    },
    refetchInterval: AGENT_READINESS_REFRESH_MS,
    // On a VM the read asks the guest for a key's status, so a batch's updates don't start it.
    meta: { liveReconcile: 'agent-settings' },
  })

  /** A link to the address already open changes no hash, so the page scrolls to Providers here. */
  function handleFixClick(event: MouseEvent<HTMLAnchorElement>) {
    const modified =
      event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    if (modified || location.hash !== READINESS_FIX_HASH) {
      return
    }
    onProvidersReopened?.()
    scrollToSubsection('providers')
  }

  // A failed read says nothing about the providers, so an earlier answer is not kept on show.
  if (readiness.isError || !readiness.data) {
    return null
  }
  const line = readinessLine(readiness.data)
  if (!line) {
    return null
  }
  return (
    <Strip role="alert">
      <Mark aria-hidden="true">!</Mark>
      <span>
        <Headline>{line.headline}</Headline> {line.detail}
      </span>
      <FixLink href={READINESS_FIX_HASH} onClick={handleFixClick}>
        Fix in Settings › Agents
      </FixLink>
    </Strip>
  )
}

const Strip = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[5]};
  padding: ${space[4]} ${space[8]};
  background: ${color.badWeak};
  border-bottom: 1px solid ${color.bad};
  font-size: ${typeVar.small.size};
  line-height: ${typeVar.small.lineHeight};
  ${media.compact} {
    padding: ${space[4]};
  }
`

const Mark = styled.span`
  flex: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: ${radius.round};
  background: ${color.bad};
  color: ${color.bg};
  font-weight: ${typeVar.brand.weight};
`

const Headline = styled.b`
  color: ${color.bad};
`

const FixLink = styled.a`
  margin-left: auto;
  font-weight: ${typeVar.bodyStrong.weight};
  white-space: nowrap;
  ${linkTouchArea}
`
