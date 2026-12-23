import { assert, describe, test } from 'vitest'
import { mediaSupportedSubjects } from './supported-subjects.ts'

const attachment = (subject_id: string, mode: 'selected' | 'declined' | 'unset') => ({
  id: `selection-${subject_id}`,
  subject_id,
  mode,
  version_id: mode === 'selected' ? 'version' : null,
  destination: 'lot_attachment' as const,
})

describe('supported-subjects', () => {
  test('a link or a selected file supports a subject; a declined or cleared choice does not', () => {
    const subjects = mediaSupportedSubjects({
      evidence: [{ linked_subject_ids: ['linked', 'both'] }, { linked_subject_ids: [] }],
      attachments: [
        attachment('both', 'selected'),
        attachment('selected', 'selected'),
        attachment('declined', 'declined'),
        attachment('cleared', 'unset'),
      ],
    })

    assert.deepEqual([...subjects].sort(), ['both', 'linked', 'selected'])
  })
})
