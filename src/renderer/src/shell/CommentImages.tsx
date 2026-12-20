import { type ClipboardEvent, useEffect, useRef, useState } from 'react'
import { type CommentImage, type CommentImageInput, type CommentImageType, isCommentImageType, MAX_COMMENT_IMAGES, MAX_COMMENT_IMAGE_SIZE, MAX_COMMENT_IMAGES_SIZE } from '../../../shared/commentImages'
import { api } from '../lib'
import { Icon } from './icons'

type Screenshot = File & { type: CommentImageType }

export function useCommentImages() {
  const [files, setFiles] = useState<Screenshot[]>([])
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const inFlight = useRef(false)
  // What's attached now, for a submit that waited on a picture still being drawn.
  const latest = useRef(files)
  latest.current = files
  const drawing = useRef<{ picture: Promise<File>; file?: File; done: Promise<void> } | null>(null)

  /** Adds a picture the app is drawing (a design's markup) when it's ready, in place of the last one added this way. */
  const attach = (picture: Promise<File>) => {
    const before = drawing.current?.file
    const job = { picture, file: undefined as File | undefined, done: Promise.resolve() }
    const put = (next: Screenshot[]) => {
      latest.current = next
      setFiles(next)
    }
    if (before) put(latest.current.filter(f => f !== before))
    drawing.current = job
    job.done = picture.then(file => {
      if (drawing.current !== job) return // cancelled, or drawn again, meanwhile
      if (latest.current.length >= MAX_COMMENT_IMAGES) return setError('Attach up to 8 screenshots')
      if (file.size > MAX_COMMENT_IMAGE_SIZE) return setError('The picture of your markup is over 8 MB, so it was left out')
      job.file = file
      put([...latest.current, file as Screenshot])
    }, err => {
      if (drawing.current === job) setError(`Could not picture your markup: ${err instanceof Error ? err.message : err}`)
    })
  }

  const paste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = Array.from(event.clipboardData.files).filter((file): file is Screenshot => isCommentImageType(file.type))
    if (!pasted.length) return
    event.preventDefault()
    if (inFlight.current) return
    const next = [...files, ...pasted]
    if (next.length > MAX_COMMENT_IMAGES) return setError('Attach up to 8 screenshots')
    if (pasted.some(file => file.size > MAX_COMMENT_IMAGE_SIZE)) return setError('Each screenshot can be up to 8 MB')
    if (next.reduce((size, file) => size + file.size, 0) > MAX_COMMENT_IMAGES_SIZE) return setError('Screenshots can be up to 24 MB in total')
    setFiles(next)
    setError('')
  }
  const remove = (index: number) => {
    setFiles(current => current.filter((_, i) => i !== index))
    setError('')
  }
  const clear = () => {
    drawing.current = null
    setFiles([])
    setError('')
  }
  const submit = async (post: (images?: CommentImageInput[]) => Promise<unknown>) => {
    if (inFlight.current) return false
    inFlight.current = true
    setSending(true)
    setError('')
    try {
      await drawing.current?.done
      const images = await Promise.all(latest.current.map(async file => ({ type: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })))
      await post(images.length ? images : undefined)
      clear()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      inFlight.current = false
      setSending(false)
    }
  }
  return { files, error, sending, paste, attach, remove, clear, submit }
}

function useImageUrl(file?: File) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!file) return
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  return url
}

function DraftImage({ file, index, remove, disabled }: { file: File; index: number; remove(): void; disabled: boolean }) {
  const url = useImageUrl(file)
  const label = `Remove screenshot ${index + 1}`
  return (
    <div className="cm-image-draft">
      {url && <img src={url} alt={`Screenshot preview ${index + 1}`} />}
      <button type="button" className="icon-btn sm" title={label} aria-label={label} disabled={disabled} onClick={remove}>
        <Icon name="close" size={14} />
      </button>
    </div>
  )
}

export function CommentDraftImages({ draft }: { draft: ReturnType<typeof useCommentImages> }) {
  return (
    <>
      {draft.files.length > 0 && (
        <div className="cm-image-drafts">
          {draft.files.map((file, index) => (
            <DraftImage key={index} file={file} index={index} remove={() => draft.remove(index)} disabled={draft.sending} />
          ))}
        </div>
      )}
      {draft.error && <p className="cm-image-error small" role="alert">{draft.error}</p>}
    </>
  )
}

function SavedImage({ path, id, index }: { path: string; id: string; index: number }) {
  const slot = useRef<HTMLDivElement>(null)
  const [url, setUrl] = useState('')
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    const element = slot.current
    if (!element) return
    let current = true
    let reading = false
    let objectUrl: string | undefined
    const observer = new IntersectionObserver(entries => {
      if (!current || reading || !entries.some(entry => entry.isIntersecting)) return
      reading = true
      observer.disconnect()
      api.commentImage(path, id).then(({ type, bytes }) => {
        if (!current) return
        objectUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }))
        setUrl(objectUrl)
      }).catch(() => {
        if (current) setMissing(true)
      })
    }, { root: element.closest('.cm-list'), rootMargin: '160px 0px' })
    observer.observe(element)
    return () => {
      current = false
      observer.disconnect()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path, id])
  return (
    <div ref={slot}>
      {missing ? <span className="small muted">Screenshot unavailable</span> :
        url ? <img src={url} alt={`Screenshot ${index + 1}`} onError={() => setMissing(true)} /> :
          <div className="cm-image-placeholder" aria-hidden="true" />}
    </div>
  )
}

export function CommentImages({ path, images }: { path: string; images?: CommentImage[] }) {
  if (!images?.length) return null
  return (
    <div className="cm-images">
      {images.map((image, index) => <SavedImage key={`${path}:${image.id}`} path={path} id={image.id} index={index} />)}
    </div>
  )
}
