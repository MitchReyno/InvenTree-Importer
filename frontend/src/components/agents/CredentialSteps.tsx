import type { ReactNode } from 'react'
import styled from 'styled-components'
import { color, radius, space, type, typeVar } from '#/theme/generated/tokens'
import { kindKey, type PastedKind, type PastedKindKey } from './credential-check'

function Outside({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

const STEPS: Record<PastedKindKey, { steps: ReactNode[]; note: string }> = {
  'claude.subscription': {
    steps: [
      <>
        On a computer with Claude Code installed, run <code>claude setup-token</code> in a terminal.
      </>,
      'In the browser window it opens, sign in with the Claude account whose Pro or Max plan the agents should use, and approve.',
      <>
        Copy the token the terminal prints (it starts <code>sk-ant-oat01-</code>) and paste it
        below.
      </>,
    ],
    note: 'The token lasts a year, and agent work counts toward that plan’s usage limits. It’s sent only to the agent VM and never shown again.',
  },
  'claude.api_key': {
    steps: [
      <>
        Open{' '}
        <Outside href="https://console.anthropic.com/settings/keys">
          Claude Console › API keys
        </Outside>{' '}
        and choose Create key.
      </>,
      'Scope the key to the workspace the agents should bill to, not the whole organisation, and name it, for example Bench Intake.',
      <>
        Copy the key (it starts <code>sk-ant-</code>) and paste it below. The Console shows it only
        once.
      </>,
    ],
    note: 'Agent work is billed to the Console organisation’s API credits, not to a Claude plan. The key is sent only to the agent VM and never shown again.',
  },
  'codex.api_key': {
    steps: [
      <>
        Open{' '}
        <Outside href="https://platform.openai.com/api-keys">OpenAI Platform › API keys</Outside>{' '}
        and choose Create new secret key.
      </>,
      'Pick the project the agents should bill to and name the key, for example Bench Intake.',
      <>
        Copy the key (it starts <code>sk-proj-</code>) and paste it below. OpenAI shows it only
        once.
      </>,
    ],
    note: 'Agent work is billed to the OpenAI Platform account’s API credits, not to a ChatGPT plan. The key is sent only to the agent VM and never shown again.',
  },
}

/** How to get a token or key, step by step, and what using it means. */
export function CredentialSteps({ kind }: { kind: PastedKind }) {
  const { steps, note } = STEPS[kindKey(kind)]

  return (
    <>
      <Steps>
        {steps.map((step, index) => (
          <li key={index}>{step}</li>
        ))}
      </Steps>
      <Note>{note}</Note>
    </>
  )
}

export const Steps = styled.ol`
  display: flex;
  flex-direction: column;
  gap: ${space[3]};
  margin: 0;
  padding-left: ${space[6]};
  /* What to type or look for stands out from the sentence around it. */
  code {
    padding: 1px ${space[2]};
    border-radius: ${radius.sm};
    background: ${color.surface2};
    ${type.mono}
  }
`

export const Note = styled.p`
  margin: 0;
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
