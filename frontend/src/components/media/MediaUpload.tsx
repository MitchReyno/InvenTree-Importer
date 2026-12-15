import { useImperativeHandle, useRef, useState, type Ref } from 'react'
import { flushSync } from 'react-dom'
import styled from 'styled-components'

import { isAndroid } from '#/browser/platform'
import { CaptureActions } from '#/components/capture/CaptureActions'
import { Button, Dialog, Small } from '#/components/ui'
import type { UploadKind, UploadQueue } from '#/media/useUploadQueue'
import { space } from '#/theme/generated/tokens'

export type EvidenceUploadHandle = {
  choose: (kind: UploadKind, groupId?: string) => void
}
interface Props {
  ref?: Ref<EvidenceUploadHandle>
  chooseDisabled: boolean
  noteDisabled: boolean
  onWriteNote?: () => void
  queue: Pick<UploadQueue, 'add'>
}

/** Picked files upload at once; their tiles show in the target group's grid. */
export function MediaUpload({ ref, chooseDisabled, noteDisabled, onWriteNote, queue }: Props) {
  const photos = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const document = useRef<HTMLInputElement>(null)
  const destination = useRef<string | undefined>(undefined)
  const area = useRef<HTMLDivElement>(null)
  const [photoSourceOpen, setPhotoSourceOpen] = useState(false)

  function choose(kind: UploadKind, groupId?: string) {
    if (chooseDisabled) {
      return
    }
    destination.current = groupId
    // Android Chrome's sheet for the photos input offers only the photo library, not the camera.
    if (kind === 'photos' && isAndroid(navigator)) {
      setPhotoSourceOpen(true)
      return
    }
    openPicker(kind === 'photos' ? photos.current : document.current)
  }

  // The choice closes first: while it is open the page behind it is inert.
  function pickPhotosFrom(input: HTMLInputElement | null) {
    flushSync(() => setPhotoSourceOpen(false))
    if (chooseDisabled) {
      return
    }
    openPicker(input)
  }

  useImperativeHandle(ref, () => ({ choose }))

  // Not gated on `chooseDisabled`: the picker's return of focus briefly re-reads the batch.
  function selected(files: FileList | null, kind: UploadKind) {
    queue.add([...(files ?? [])], kind, destination.current)
  }

  return (
    // Focusable by script, for when the choice closes after its opener was disabled.
    <UploadArea ref={area} tabIndex={-1}>
      <CaptureActions
        mediaDisabled={chooseDisabled}
        noteDisabled={noteDisabled}
        writeNote={onWriteNote}
        takePhotos={() => choose('photos')}
        addDocument={() => choose('document')}
      />
      <input
        ref={photos}
        hidden
        aria-label="Choose photos"
        type="file"
        multiple
        accept="image/jpeg,image/png"
        disabled={chooseDisabled}
        onChange={(event) => selected(event.target.files, 'photos')}
      />
      <input
        ref={camera}
        hidden
        aria-label="Take a photo"
        type="file"
        accept="image/jpeg,image/png"
        capture="environment"
        disabled={chooseDisabled}
        onChange={(event) => selected(event.target.files, 'photos')}
      />
      <input
        ref={document}
        hidden
        aria-label="Choose document"
        type="file"
        multiple
        accept="application/pdf"
        disabled={chooseDisabled}
        onChange={(event) => selected(event.target.files, 'document')}
      />
      <Small>JPEG, PNG or PDF · up to 20 MiB each. Originals stay private and unchanged.</Small>
      {photoSourceOpen && (
        <Dialog
          title="Take photos"
          onClose={() => setPhotoSourceOpen(false)}
          returnFocus={() => area.current}
        >
          <PhotoSources>
            <Button
              size="lg"
              icon="◉"
              disabled={chooseDisabled}
              onClick={() => pickPhotosFrom(camera.current)}
            >
              Camera
            </Button>
            <Button
              size="lg"
              icon="▦"
              disabled={chooseDisabled}
              onClick={() => pickPhotosFrom(photos.current)}
            >
              Photo library
            </Button>
          </PhotoSources>
        </Dialog>
      )}
    </UploadArea>
  )
}

function openPicker(input: HTMLInputElement | null) {
  if (input) {
    input.value = ''
    input.click()
  }
}

const PhotoSources = styled.div`
  display: grid;
  gap: ${space[4]};
`

const UploadArea = styled.div`
  display: grid;
  gap: ${space[5]};
  min-width: 0;
  p {
    overflow-wrap: anywhere;
  }
`
