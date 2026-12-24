import type { DatasheetFetchRefusal } from '@invimport/contracts/media'
import { CaptureError } from '#/capture/model.ts'

/** A fetch that kept nothing. */
export class FetchRefusal extends CaptureError {
  constructor(code: DatasheetFetchRefusal, options?: ErrorOptions) {
    super(409, code, undefined, options)
  }
}

export function refuseFetch(code: DatasheetFetchRefusal): never {
  throw new FetchRefusal(code)
}
