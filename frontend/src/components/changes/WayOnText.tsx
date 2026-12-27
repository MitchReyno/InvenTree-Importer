import type { WayOn } from '#/changes/way-on'
import { RoundText } from './RoundText'

interface Props {
  batchId: string
  way: WayOn | null | undefined
}

/** What can be done about a step its round never made, after that step's own sentence. */
export function WayOnText({ batchId, way }: Props) {
  if (!way) {
    return null
  }
  const text = ` ${way.text}`
  return way.round ? (
    <RoundText batchId={batchId} round={way.round}>
      {text}
    </RoundText>
  ) : (
    text
  )
}
