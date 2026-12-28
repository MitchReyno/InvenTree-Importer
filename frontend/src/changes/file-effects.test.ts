import { describe, expect, it } from 'vitest'
import type { CaptureSnapshotDto, SupportedEffectResultDto } from '@invimport/contracts'
import { mediaId, photoEvidence, photoVersion } from '#/test/media-evidence'
import { fileNames, fileRecord, sentFile } from './file-effects'

type Effect = SupportedEffectResultDto

const PART = mediaId(10)
const batch = {
  parts: [{ id: PART, label: 'Timer chip' }],
  observations: [{ model: 'part', pk: '144', label: 'NE555' }],
} as unknown as CaptureSnapshotDto

const effect = (kind: Effect['kind'], inputs: Effect['inputs'], key = 20): Effect => ({
  operation_key: mediaId(key),
  part_subject_id: PART,
  kind,
  label: 'Step',
  dependencies: [],
  inputs,
  certainty: 'none',
  remote_pks: [],
  verification: null,
  recovery_action: null,
})

describe('the files a round sends', () => {
  const book = photoVersion(0x102, 2, { media_type: 'application/pdf' })
  const pages = photoVersion(0x103, 2, {
    kind: 'derived',
    media_type: 'application/pdf',
    recipe: {
      version: 'pdf-page-extract/1',
      source_version_id: book.id,
      source_digest: book.digest,
      first_page: 140,
      last_page: 142,
    },
  })
  const names = fileNames({
    evidence: [photoEvidence(2, 'timers.pdf', { versions: [book, pages] })],
    removed: [
      {
        id: mediaId(3),
        label: 'gone.pdf',
        position: 1,
        removed_versions: [{ id: mediaId(0x104), kind: 'original', media_type: 'application/pdf' }],
      },
    ] as unknown as Parameters<typeof fileNames>[0]['removed'],
  })

  it('are named as the batch names them, with the pages that were cut', () => {
    const sent = (version_id: string) => sentFile(effect('part_attachment', { version_id }), names)

    expect([pages.id, book.id, mediaId(0x104), mediaId(0x999)].map(sent)).toEqual([
      'timers.pdf · pages 140–142',
      'timers.pdf',
      'gone.pdf',
      undefined,
    ])
    expect(sentFile(effect('create_part', { version_id: book.id }), names)).toBeUndefined()
  })

  it('say the Part or manufacturer part they go on, whether it is new or already there', () => {
    const maker = effect('add_manufacturer_part', { MPN: 'NE555', manufacturer: '71' }, 21)
    const makerOfNew = effect('manufacturer', { MPN: 'LM555', manufacturer: '72' }, 23)
    const made = effect('create_part', { name: 'NE555 timer' }, 22)

    const on = (
      kind: Effect['kind'],
      inputs: Effect['inputs'],
      effects = [maker, makerOfNew, made],
    ) => fileRecord(effect(kind, inputs), effects, batch)

    const created = { destination_key: `created:${PART}:digest` }
    expect(on('part_attachment', created)).toEqual({ name: 'Part NE555 timer' })
    expect(on('part_attachment', created, [])).toEqual({ name: 'Part Timer chip' })
    expect(on('part_attachment', { destination_key: 'existing:144' })).toEqual({
      name: 'Part NE555',
      path: 'web/part/144/',
    })
    expect(on('datasheet_fill', { part: '9' })).toEqual({ name: 'Part #9', path: 'web/part/9/' })
    // A new Part's image has an empty Part, since only its create gives it one.
    expect(on('part_image', { part: '' })).toEqual({ name: 'Part NE555 timer' })

    const added = { manufacturer_part_operation_key: maker.operation_key }
    expect(on('manufacturer_datasheet', added)?.name).toBe('manufacturer part NE555 · company #71')
    expect(
      on('manufacturer_datasheet', { manufacturer_part_operation_key: makerOfNew.operation_key })
        ?.name,
    ).toBe('manufacturer part LM555')
    expect(on('manufacturer_datasheet', { manufacturer_part: '88' })?.name).toBe(
      'manufacturer part #88',
    )
    expect(on('manufacturer_datasheet', added, [])?.name).toBe('the manufacturer part')
    expect(on('parameter_fill', { part: '144' })).toBeUndefined()
  })
})
