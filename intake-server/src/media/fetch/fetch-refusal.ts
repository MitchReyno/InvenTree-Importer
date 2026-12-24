import { CaptureError } from '#/capture/model.ts'

/** What each refusal tells the operator to do. */
export const FETCH_REFUSALS = {
  datasheet_url_changed:
    'Research’s datasheet address changed or is no longer on this lot. Refresh and try again.',
  datasheet_address_refused:
    'That address isn’t a public web page the server may fetch from. Download the PDF yourself and add it in Capture.',
  datasheet_redirected:
    'That address sends the reader to another one, which isn’t followed. Open it in your browser, then add the PDF in Capture.',
  datasheet_unreachable:
    'The address didn’t answer with a file. Try again, or download the PDF yourself and add it in Capture.',
  datasheet_timed_out:
    'The address took too long to send the file. Try again, or download the PDF yourself and add it in Capture.',
  datasheet_not_pdf:
    'The address doesn’t serve a PDF. It may be a web page or viewer: open it, download the PDF and add it in Capture.',
  datasheet_too_large:
    'The file at that address is over 20 MiB, the most this app keeps. Add a smaller PDF in Capture.',
} as const
export type FetchRefusalCode = keyof typeof FETCH_REFUSALS

/** A fetch that kept nothing. */
export class FetchRefusal extends CaptureError {
  constructor(code: FetchRefusalCode, options?: ErrorOptions) {
    super(409, code, undefined, options)
  }
}

export function refuseFetch(code: FetchRefusalCode): never {
  throw new FetchRefusal(code)
}
