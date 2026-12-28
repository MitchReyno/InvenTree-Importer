import { useDroppable } from '@dnd-kit/react'
import { renderHook } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { mediaId } from '#/test/media-evidence'
import { useEvidenceDropZone } from './EvidenceDropZone'

vi.mock('@dnd-kit/react', { spy: true })

const zone = (groupId: string | null, disabled = false) =>
  renderHook(() => useEvidenceDropZone(groupId, 'Packet A · 2 files', disabled)).result.current

test('a group is a target named for it, and the ungrouped files are one too', () => {
  expect(zone(mediaId(900)).dropState).toBe('none')
  expect(useDroppable).toHaveBeenLastCalledWith({
    id: `group:${mediaId(900)}`,
    data: { label: 'Packet A · 2 files' },
    disabled: false,
  })
  zone(null, true)
  expect(useDroppable).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: 'group:ungrouped', disabled: true }),
  )
})

test('a file held over the group marks it', () => {
  const ref = vi.fn()
  vi.mocked(useDroppable).mockReturnValueOnce({ ref, isDropTarget: true } as never)
  expect(zone(mediaId(900))).toEqual({ ref, dropState: 'over' })
})
