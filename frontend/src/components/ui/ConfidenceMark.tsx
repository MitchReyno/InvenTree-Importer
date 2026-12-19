import styled, { css } from 'styled-components'
import { color, typeVar } from '#/theme/generated/tokens'

export type ConfidenceLevel = 'high' | 'medium' | 'low'

export const CONFIDENCE_WORD: Record<ConfidenceLevel, string> = {
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

/** How many of the three bars are filled: the level reads from the mark's shape, not its colour. */
const FILLED: Record<ConfidenceLevel, number> = { high: 3, medium: 2, low: 1 }

const MARK_COLOR: Record<ConfidenceLevel, string> = {
  high: color.confidenceHigh,
  medium: color.confidenceMedium,
  low: color.confidenceLow,
}

const WORD_COLOR: Record<ConfidenceLevel, string> = {
  high: color.confidenceHighText,
  medium: color.confidenceMediumText,
  low: color.confidenceLowText,
}

type ConfidenceMarkProps = {
  level: ConfidenceLevel
  /** Words after the level, such as " confidence". */
  suffix?: string
  /** A tooltip: true gives "High confidence"; text follows it, saying why. */
  title?: boolean | string
}

/** A value's confidence: three bars, filled by level, and the level's word in its colour. */
export function ConfidenceMark({ level, suffix = '', title = false }: ConfidenceMarkProps) {
  const words = `${CONFIDENCE_WORD[level]}${suffix}`

  return (
    <Mark
      $level={level}
      title={
        title
          ? `${CONFIDENCE_WORD[level]} confidence${typeof title === 'string' ? `. ${title}` : ''}`
          : undefined
      }
    >
      <Bars aria-hidden="true" $level={level}>
        {[0, 1, 2].map((bar) => (
          <i key={bar} data-bar={bar < FILLED[level] ? 'on' : 'off'} />
        ))}
      </Bars>
      {words}
    </Mark>
  )
}

const Mark = styled.span<{ $level: ConfidenceLevel }>`
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: ${typeVar.bodyStrong.weight};
  white-space: nowrap;
  color: ${({ $level }) => WORD_COLOR[$level]};
`

const Bars = styled.span<{ $level: ConfidenceLevel }>`
  display: inline-flex;
  flex: none;
  align-items: flex-end;
  gap: 1.5px;
  height: 11px;
  i {
    display: block;
    width: 3px;
    border-radius: 1px;
    background: ${color.lineStrong};
  }
  i:nth-child(1) {
    height: 5px;
  }
  i:nth-child(2) {
    height: 8px;
  }
  i:nth-child(3) {
    height: 11px;
  }
  ${({ $level }) => css`
    i[data-bar='on'] {
      background: ${MARK_COLOR[$level]};
    }
  `}
`
