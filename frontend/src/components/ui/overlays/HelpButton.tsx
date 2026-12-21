import { useState, type ReactNode } from 'react'
import styled from 'styled-components'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'
import { HelpIcon, InfoIcon } from '#/components/ui/foundations/icons'
import { hoverTransition } from '#/components/ui/foundations/motion'
import { Popover } from './Popover'

type HelpButtonProps = {
  /** Says what it explains, such as "About groups". */
  label: string
  /** One or two sentences; also the hover tooltip. */
  explanation: string
  /** Facts about the thing explained, such as when it was saved, shown under the explanation. */
  detail?: ReactNode
  /** `info`: a quiet "i" beside a field's label or control, where a filled disc would shout. */
  variant?: 'help' | 'info'
  /** `warn`: an amber `info` button, when what it explains may be out of date. */
  tone?: 'warn'
}

/**
 * Holds the explanation a heading, legend or shortcut list would otherwise print in grey. Only for
 * "what is this?" and its detail: never a warning or anything a person must read to act.
 */
export function HelpButton({
  label,
  explanation,
  detail,
  variant = 'help',
  tone,
}: HelpButtonProps) {
  const [open, setOpen] = useState(false)

  return (
    <Popover
      label={label}
      open={open}
      onOpenChange={setOpen}
      align="start"
      trigger={
        variant === 'info' ? (
          <Info type="button" aria-label={label} title={explanation} data-tone={tone}>
            <InfoIcon />
          </Info>
        ) : (
          <Disc type="button" aria-label={label} title={explanation}>
            <HelpIcon />
          </Disc>
        )
      }
    >
      <Explanation>{explanation}</Explanation>
      {detail && <Detail>{detail}</Detail>}
    </Popover>
  )
}

// A 22px disc whose hit area reaches the 44px touch target.
const Disc = styled.button`
  position: relative;
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: ${radius.round};
  background: ${color.accentWeak};
  color: ${color.accent};
  cursor: help;
  ${hoverTransition}
  &::after {
    content: '';
    position: absolute;
    left: 50%;
    top: 50%;
    width: ${size.touch};
    height: ${size.touch};
    transform: translate(-50%, -50%);
  }
  &:hover,
  &[aria-expanded='true'] {
    border-color: ${color.accent};
  }
  svg {
    display: block;
    width: 13px;
    height: 13px;
  }
`

// The same hit area, with no ground until it is open or hovered.
const Info = styled(Disc)`
  width: 28px;
  height: 28px;
  background: transparent;
  color: ${color.muted};
  cursor: pointer;
  &:hover,
  &[aria-expanded='true'] {
    border-color: transparent;
    background: ${color.accentWeak};
    color: ${color.fg};
  }
  &[data-tone='warn'] {
    color: ${color.warn};
  }
  svg {
    width: 16px;
    height: 16px;
  }
`

const Explanation = styled.p`
  max-width: 300px;
  margin: 0;
  padding: ${space[3]} ${space[4]};
  font-size: ${typeVar.small.size};
`

const Detail = styled.div`
  max-width: 300px;
  padding: 0 ${space[4]} ${space[3]};
  font-size: ${typeVar.small.size};
  color: ${color.muted};
  code {
    overflow-wrap: anywhere;
  }
`
