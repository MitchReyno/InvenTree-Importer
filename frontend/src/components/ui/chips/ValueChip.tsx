import { useState } from 'react'
import styled, { css } from 'styled-components'
import { color, radius, space } from '#/theme/generated/tokens'
import { CONFIDENCE_WORD, ConfidenceMark, type ConfidenceLevel } from './ConfidenceMark'
import { InfoIcon, SourcesIcon } from '#/components/ui/foundations/icons'
import { hoverTransition } from '#/components/ui/foundations/motion'
import { Popover } from '#/components/ui/overlays/Popover'
import { linkTouchArea } from '#/components/ui/foundations/primitives'
import { ValueChipPopover, type ValueDetails } from './ValueChipPopover'

/** How many sources a value has, and how many different values conflict (0 when none do). */
export type SourcesCount = { count: number; conflicting: number }

type SourcesState = 'sources' | 'none' | 'conflict'

function stateOf(sources: SourcesCount): SourcesState {
  if (sources.conflicting > 0) {
    return 'conflict'
  }

  return sources.count === 0 ? 'none' : 'sources'
}

function sourcesWords(sources: SourcesCount) {
  switch (stateOf(sources)) {
    case 'conflict':
      return `${sources.conflicting} values conflict`
    case 'none':
      return 'No sources'
    case 'sources':
      return sources.count === 1 ? '1 source' : `${sources.count} sources`
  }
}

function sourcesForName(sources: SourcesCount) {
  switch (stateOf(sources)) {
    case 'conflict':
      return `sources conflict, ${sources.conflicting} different values`
    case 'none':
      return 'no sources'
    case 'sources':
      return sourcesWords(sources)
  }
}

type ValueChipProps = ValueDetails & {
  confidence: ConfidenceLevel
  sources: SourcesCount
  /** For tables and tight rows: the sources half is an icon or glyph and a number. */
  compact?: boolean
}

/**
 * An agent's value as one chip in two halves: how sure the agent is, and what the value rests on.
 * A warning about the sources fills only the sources half and leads with a glyph, so it never
 * relies on colour. The chip opens the value's details.
 */
export function ValueChip({ confidence, sources, compact = false, ...details }: ValueChipProps) {
  const [open, setOpen] = useState(false)
  const state = stateOf(sources)
  const level = CONFIDENCE_WORD[confidence]

  return (
    <Popover
      label={`${details.field}: confidence and sources`}
      open={open}
      onOpenChange={setOpen}
      align="start"
      width="340px"
      trigger={
        <Chip
          type="button"
          $state={state}
          aria-label={`${details.field}: ${level} confidence, ${sourcesForName(sources)}. Show details.`}
          title={`${level} confidence · ${sourcesWords(sources)}`}
        >
          <Level>
            <ConfidenceMark level={confidence} />
          </Level>
          <Sources>
            <SourcesLead state={state} />
            {compact ? (
              <Count>{state === 'conflict' ? sources.conflicting : sources.count}</Count>
            ) : (
              sourcesWords(sources)
            )}
            {!compact && <InfoIcon data-more="" />}
          </Sources>
        </Chip>
      }
    >
      <ValueChipPopover
        confidence={confidence}
        sources={sources}
        close={() => setOpen(false)}
        {...details}
      />
    </Popover>
  )
}

/** The sources icon, or the warning's glyph in its place. */
function SourcesLead({ state }: { state: SourcesState }) {
  switch (state) {
    case 'conflict':
      return <b aria-hidden="true">×</b>
    case 'none':
      return <b aria-hidden="true">!</b>
    case 'sources':
      return <SourcesIcon data-icon="" />
  }
}

const Level = styled.span`
  display: inline-flex;
  align-items: center;
  padding: 0 ${space[3]};
`

const Sources = styled.span`
  display: inline-flex;
  align-items: center;
  gap: ${space[2]};
  padding: 0 5px;
  border-left: 1px solid ${color.line};
  color: ${color.muted};
  b {
    font-weight: 700;
  }
  [data-icon] {
    flex: none;
    width: 12px;
    height: 12px;
  }
  [data-more] {
    flex: none;
    width: 11px;
    height: 11px;
    opacity: 0.8;
  }
`

const Count = styled.span`
  font-variant-numeric: tabular-nums;
`

const warnings = {
  sources: css``,
  none: css`
    border-color: ${color.warn};
    ${Sources} {
      border-left-color: ${color.warn};
      background: ${color.warnWeak};
      color: ${color.warn};
    }
  `,
  conflict: css`
    border-color: ${color.bad};
    ${Sources} {
      border-left-color: ${color.bad};
      background: ${color.badWeak};
      color: ${color.bad};
    }
  `,
}

const Chip = styled.button<{ $state: SourcesState }>`
  display: inline-flex;
  align-items: stretch;
  padding: 0;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.sm};
  background: ${color.surface};
  font: inherit;
  /* literal-allowed: the chip reads one step under small text, as in the design system */
  font-size: 11.5px;
  line-height: 1.6;
  white-space: nowrap;
  cursor: pointer;
  ${({ $state }) => warnings[$state]}
  ${linkTouchArea}
  ${hoverTransition}
  &:hover,
  &:focus-visible,
  &[aria-expanded='true'] {
    border-color: ${color.accent};
  }
`
