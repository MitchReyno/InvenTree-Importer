import type { Pool } from 'pg'
import { FIRST_PKS } from './inventree-1.5.0-shared.ts'

export async function initializePartAttachmentFake(pool: Pool) {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS fake_part_attachment(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.attachment}) PRIMARY KEY,request_id bigint NOT NULL REFERENCES fake_request(id),part text NOT NULL,filename text NOT NULL,comment text NOT NULL,media_type text NOT NULL,bytes bytea NOT NULL)`,
  )
  // `part` holds the PK of whatever record the file is on.
  await pool.query(
    `ALTER TABLE fake_part_attachment ADD COLUMN IF NOT EXISTS model_type text NOT NULL DEFAULT 'part'`,
  )
}

const HEADER =
  /^Content-Disposition: form-data; name="([a-z_]+)"(?:; filename="([^"\r\n]+)")?(?:\r\nContent-Type: ([a-z]+\/[a-z]+))?$/

export interface FormPart {
  name: string
  filename: string | undefined
  mediaType: string | undefined
  bytes: Buffer
}

/** The parts of a body in the app's multipart framing, each name once. Throws on any other body. */
export function formParts(bytes: Buffer, contentType: string): FormPart[] {
  const boundary = /^multipart\/form-data; boundary=(bench-[a-f0-9-]+)$/.exec(contentType)?.[1]
  if (!boundary || bytes.length > 20979712) {
    throw new Error('invalid_fake_multipart')
  }
  const marker = Buffer.from(`--${boundary}`)
  const separator = Buffer.from(`\r\n--${boundary}`)
  const parts = new Map<string, FormPart>()
  let cursor = 0
  for (;;) {
    if (!bytes.subarray(cursor, cursor + marker.length).equals(marker)) {
      throw new Error('invalid_fake_multipart')
    }
    cursor += marker.length
    if (bytes.subarray(cursor, cursor + 4).equals(Buffer.from('--\r\n'))) {
      cursor += 4
      break
    }
    if (!bytes.subarray(cursor, cursor + 2).equals(Buffer.from('\r\n'))) {
      throw new Error('invalid_fake_multipart')
    }
    cursor += 2
    const headerEnd = bytes.indexOf(Buffer.from('\r\n\r\n'), cursor)
    if (headerEnd < 0 || headerEnd - cursor > 8192) {
      throw new Error('invalid_fake_multipart')
    }
    const header = HEADER.exec(bytes.subarray(cursor, headerEnd).toString('utf8'))
    const end = bytes.indexOf(separator, headerEnd + 4)
    if (!header || parts.has(header[1]!) || end < 0) {
      throw new Error('invalid_fake_multipart')
    }
    parts.set(header[1]!, {
      name: header[1]!,
      filename: header[2],
      mediaType: header[3],
      bytes: bytes.subarray(headerEnd + 4, end),
    })
    cursor = end + 2
  }
  if (cursor !== bytes.length) {
    throw new Error('invalid_fake_multipart')
  }
  return [...parts.values()]
}

/** The file names and types an upload may have. */
interface UploadedFiles {
  filename: RegExp
  mediaTypes: string[]
}

const BENCH_FILES: UploadedFiles = {
  filename: /^bench-[a-f0-9-]+\.(?:png|jpg|pdf)$/,
  mediaTypes: ['image/png', 'image/jpeg', 'application/pdf'],
}

/** The app's attachment multipart framing, whatever model type it names. */
export function parseAttachmentMultipart(bytes: Buffer, contentType: string, files = BENCH_FILES) {
  const parts = formParts(bytes, contentType)
  const named = new Map(parts.map((part) => [part.name, part]))
  const text = (name: string) => named.get(name)!.bytes.toString()
  const file = named.get('attachment')
  const taken = ({ filename, mediaType }: FormPart) =>
    (filename === undefined || files.filename.test(filename)) &&
    (mediaType === undefined || files.mediaTypes.includes(mediaType))
  if (
    [...named.keys()].sort().join(',') !== 'attachment,comment,model_id,model_type' ||
    !parts.every(taken) ||
    !file?.filename ||
    !file.mediaType
  ) {
    throw new Error('invalid_fake_multipart')
  }
  return {
    modelType: text('model_type'),
    modelId: text('model_id'),
    comment: text('comment'),
    filename: file.filename,
    mediaType: file.mediaType,
    bytes: file.bytes,
  }
}
