import type { MediaSnapshotDto } from '@invimport/contracts'
import { canonical, strictJson } from '@invimport/contracts/json'
import { INVENTREE_UPLOAD_LIMIT, INVENTREE_UPLOAD_LIMIT_BYTES } from '@invimport/contracts/media'
import { decodeStored, sha256, verifyBytes } from '#/digest.ts'
import { storedZip, storedZipSize } from './stored-zip.ts'
import { boundedName, boundedText } from './text.ts'

/** Also the zip's format: a build that would make other bytes for a list needs a new version. */
export const EVIDENCE_ARCHIVE_VERSION = 'bench-evidence-archive/1'
/** The most `manual_preparation_archive` keeps. */
export const MAX_ARCHIVE_LIST_BYTES = 262144

const LEFT_OUT_NAME = 'Files left out.txt'
const MAX_STEM_CHARACTERS = 90

/** A photo or document of the batch, as it was uploaded or fetched. */
export interface ArchivedFile {
  version_id: string
  /** Its name in the zip, which no other file there has. */
  name: string
  sha256: string
  byte_size: string
}

/** What a round's archive holds. The same list always gives the same zip. */
export interface EvidenceArchive {
  version: typeof EVIDENCE_ARCHIVE_VERSION
  files: ArchivedFile[]
  /** The largest files, without which the zip fits InvenTree's upload limit. */
  left_out: ArchivedFile[]
}

export interface EncodedEvidenceArchive {
  bytes: Buffer
  digest: Buffer
}

/** The archive of a batch's photos and documents, or null for a batch with none. */
export function evidenceArchive(
  evidence: MediaSnapshotDto['evidence'],
  limitBytes = INVENTREE_UPLOAD_LIMIT_BYTES,
): EvidenceArchive | null {
  const files = evidence.flatMap(({ label, versions }, index): ArchivedFile[] => {
    const original = versions.find((version) => version.kind === 'original')
    return original
      ? [
          {
            version_id: original.id,
            name: nameInZip(index, label, original.media_type),
            sha256: original.digest,
            byte_size: original.byte_size,
          },
        ]
      : []
  })
  if (!files.length) {
    return null
  }

  const largestFirst = files.toSorted(
    (left, right) => Number(right.byte_size) - Number(left.byte_size),
  )
  const leftOut = new Set<ArchivedFile>()

  const split = (): EvidenceArchive => ({
    version: EVIDENCE_ARCHIVE_VERSION,
    files: files.filter((file) => !leftOut.has(file)),
    left_out: files.filter((file) => leftOut.has(file)),
  })

  for (const file of largestFirst) {
    if (archiveBytes(split()) <= limitBytes) {
      break
    }
    leftOut.add(file)
  }
  return split()
}

const EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'application/pdf': ['.pdf'],
}

/** Numbered, so two files of one name both keep it. */
function nameInZip(index: number, label: string, mediaType: string) {
  const name = boundedName(label).replace(/[<>:"/\\|?*]/g, '_')
  const written = /\.[A-Za-z0-9]{1,5}$/.exec(name)?.[0] ?? ''
  const known = EXTENSIONS[mediaType]
  const kept = !known || known.includes(written.toLowerCase()) ? written : ''
  const stem = boundedText(name.slice(0, name.length - kept.length), MAX_STEM_CHARACTERS).text
  const number = String(index + 1).padStart(3, '0')
  return `${number} ${stem.trim()}${kept || (known?.[0] ?? '')}`
}

function leftOutText(leftOut: readonly ArchivedFile[]) {
  return Buffer.from(
    [
      `InvenTree takes files of up to ${INVENTREE_UPLOAD_LIMIT}, so this archive leaves out:`,
      '',
      ...leftOut.map(({ name, byte_size: size, sha256: digest }) =>
        [name, `  ${size} bytes, SHA-256 ${digest}`].join('\n'),
      ),
      '',
    ].join('\n'),
  )
}

/** How large the list's zip is, which needs none of its files. */
export function archiveBytes({ files, left_out: leftOut }: EvidenceArchive) {
  return storedZipSize([
    ...files.map(({ name, byte_size: size }) => ({ name, size: Number(size) })),
    ...(leftOut.length ? [{ name: LEFT_OUT_NAME, size: leftOutText(leftOut).length }] : []),
  ])
}

/** The list's zip. `read` gives a stored file by its digest, having checked it. */
export async function buildArchive(
  { files, left_out: leftOut }: EvidenceArchive,
  read: (digest: string) => Promise<Buffer>,
): Promise<Buffer> {
  const entries = []
  for (const { name, sha256: digest } of files) {
    entries.push({ name, bytes: await read(digest) })
  }
  if (leftOut.length) {
    entries.push({ name: LEFT_OUT_NAME, bytes: leftOutText(leftOut) })
  }
  return storedZip(entries)
}

/** Named by its own bytes, so any round's search of the order finds it. */
export function archiveName(digest: Buffer) {
  return `evidence-${digest.toString('hex').slice(0, 12)}.zip`
}

export function encodeEvidenceArchive(archive: EvidenceArchive): EncodedEvidenceArchive {
  const bytes = Buffer.from(canonical(archive))
  return { bytes, digest: sha256(bytes) }
}

/** The list the approved plan names, or a refusal. */
export function decodeEvidenceArchive(bytes: Buffer, archiveDigest: string): EvidenceArchive {
  return decodeStored(() => {
    verifyBytes(bytes, Buffer.from(archiveDigest, 'hex'))
    const archive = strictJson(bytes.toString('utf8'), MAX_ARCHIVE_LIST_BYTES) as EvidenceArchive
    if (archive.version !== EVIDENCE_ARCHIVE_VERSION) {
      throw new Error('evidence_archive_version_unknown')
    }
    return archive
  })
}
