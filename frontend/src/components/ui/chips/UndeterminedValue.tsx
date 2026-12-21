import { useState } from 'react'
import styled from 'styled-components'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { Button } from '#/components/ui/inputs/Button'
import { InfoIcon } from '#/components/ui/foundations/icons'
import { Popover } from '#/components/ui/overlays/Popover'
import { linkTouchArea, Small } from '#/components/ui/foundations/primitives'

type UndeterminedValueProps = {
  field: string
  /** The agent's reason, such as "The code is scratched off." */
  why: string
  /** For tables and tight rows: a dash whose tooltip gives the words. */
  compact?: boolean
  /** Opens the evidence; without it there is no Open evidence action. */
  onOpen?: () => void
  /** Lets the operator enter the value; without it there is no Enter value action. */
  onEnter?: () => void
}

/**
 * A field the agent looked for and could not determine. It has no level and no sources, so it
 * shows no chip: the words, the agent's reason, and details on demand.
 */
export function UndeterminedValue({
  field,
  why,
  compact = false,
  onOpen,
  onEnter,
}: UndeterminedValueProps) {
  const [open, setOpen] = useState(false)

  function run(action: () => void) {
    setOpen(false)
    action()
  }

  const trigger = compact ? (
    <Dash
      type="button"
      aria-label={`${field}: could not determine. Show why.`}
      title={`Could not determine · ${why}`}
    >
      —
    </Dash>
  ) : (
    <Words type="button" aria-label={`${field}: could not determine. Show why.`}>
      Could not determine
      <InfoIcon data-more="" />
    </Words>
  )

  return (
    <Stack>
      <Popover
        label={`${field}: could not determine`}
        open={open}
        onOpenChange={setOpen}
        align="start"
        width="300px"
        trigger={trigger}
      >
        <Head>
          <Small>{field}</Small>
          <b>Could not determine</b>
          <Small>{why}</Small>
        </Head>
        {(onOpen || onEnter) && (
          <Actions>
            {onOpen && (
              <Button size="sm" onClick={() => run(onOpen)}>
                Open evidence
              </Button>
            )}
            {onEnter && (
              <Button size="sm" variant="ghost" onClick={() => run(onEnter)}>
                Enter value
              </Button>
            )}
          </Actions>
        )}
      </Popover>
      {!compact && <Why>{why}</Why>}
    </Stack>
  )
}

const Stack = styled.span`
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  min-width: 0;
`

const Words = styled.button`
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0;
  border: 0;
  border-bottom: 1px dashed ${color.lineStrong};
  background: none;
  color: ${color.fg};
  font: inherit;
  font-style: italic;
  cursor: pointer;
  ${linkTouchArea}
  [data-more] {
    flex: none;
    width: 11px;
    height: 11px;
    opacity: 0.8;
  }
`

const Dash = styled.button`
  padding: 0 ${space[3]};
  border: 1px dashed ${color.lineStrong};
  border-radius: ${radius.sm};
  background: none;
  color: ${color.muted};
  font: inherit;
  cursor: pointer;
  ${linkTouchArea}
`

const Why = styled.span`
  ${type.small}
  color: ${color.muted};
`

const Head = styled.div`
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: ${space[2]};
  padding: ${space[5]} ${space[6]};
`

const Actions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[4]};
  padding: ${space[2]} ${space[6]} ${space[5]};
`
