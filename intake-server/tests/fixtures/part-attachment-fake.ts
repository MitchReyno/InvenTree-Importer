import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Pool } from 'pg'
import { FIRST_PKS, notFound } from './inventree-1.5.0-shared.ts'

export async function initializePartAttachmentFake(pool: Pool) {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS fake_part_attachment(pk bigint GENERATED ALWAYS AS IDENTITY(START WITH ${FIRST_PKS.attachment}) PRIMARY KEY,request_id bigint NOT NULL REFERENCES fake_request(id),part text NOT NULL,filename text NOT NULL,comment text NOT NULL,media_type text NOT NULL,bytes bytea NOT NULL)`,
  )
  // The InvenTree 1.5.0 behaviour also stores stock attachments here; `part` then holds the item.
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

function multipart(bytes: Buffer, contentType: string) {
  const value = parseAttachmentMultipart(bytes, contentType)
  if (value.modelType !== 'part') {
    throw new Error('invalid_fake_multipart')
  }
  return { ...value, part: value.modelId }
}

function metadata(
  row: { pk: string; part: string; filename: string; comment: string; bytes: Buffer },
  fault: string,
) {
  const fields = {
    pk: row.pk,
    model_type: 'part',
    model_id: fault === 'part_attachment_wrong_parent' ? '93' : row.part,
    filename: row.filename,
    comment: row.comment,
    file_size: row.bytes.length,
    attachment:
      fault === 'part_attachment_external'
        ? 'https://outside.invalid/forbidden'
        : `/media/attachments/part/${row.part}/${row.filename}`,
  }
  return fault === 'part_attachment_incomplete' ? { pk: row.pk, filename: row.filename } : fields
}

/** Generic InvenTree1.5.0-shaped multipart/metadata/local-media contract, persisted in the owned fake. */
export async function partAttachmentFakeRequest(
  pool: Pool,
  request: IncomingMessage,
  response: ServerResponse,
  bytes: Buffer,
  fault: string,
  requestId: string,
): Promise<boolean> {
  const path = request.url ?? ''
  if (request.method === 'POST' && path === '/api/attachment/') {
    const value = multipart(bytes, String(request.headers['content-type']))
    const row = (
      await pool.query(
        'INSERT INTO fake_part_attachment(request_id,part,filename,comment,media_type,bytes) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
        [requestId, value.part, value.filename, value.comment, value.mediaType, value.bytes],
      )
    ).rows[0]
    if (fault === 'part_attachment_drop') {
      response.destroy()
      return true
    }
    response
      .writeHead(201, { 'content-type': 'application/json' })
      .end(
        JSON.stringify(
          fault === 'part_attachment_malformed' ? { pk: row.pk } : metadata(row, fault),
        ),
      )
    return true
  }
  const known = /^\/api\/attachment\/([1-9][0-9]*)\/$/.exec(path)
  if (request.method === 'GET' && known) {
    const row = (await pool.query('SELECT * FROM fake_part_attachment WHERE pk=$1', [known[1]]))
      .rows[0]
    if (!row) {
      notFound(response, 'Attachment')
      return true
    }
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify(metadata(row, fault)))
    return true
  }
  const file =
    /^\/media\/attachments\/part\/([1-9][0-9]*)\/(bench-[a-f0-9-]+\.(?:pdf|png|jpg))$/.exec(path)
  if (request.method === 'GET' && file) {
    const row = (
      await pool.query('SELECT * FROM fake_part_attachment WHERE part=$1 AND filename=$2', [
        file[1],
        file[2],
      ])
    ).rows[0]
    if (!row) {
      response.writeHead(404).end()
      return true
    }
    if (fault === 'part_attachment_redirect') {
      response.writeHead(307, { location: '/forbidden-redirect-sink' }).end()
      return true
    }
    response.writeHead(200, { 'content-type': row.media_type })
    response.end(
      fault === 'part_attachment_wrong_content'
        ? Buffer.from('different file')
        : fault === 'part_attachment_oversized'
          ? Buffer.alloc(20971521)
          : row.bytes,
    )
    return true
  }
  return false
}
