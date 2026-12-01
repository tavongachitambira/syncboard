"use client"

import * as React from "react"
import {
  CheckIcon,
  FileIcon,
  RotateCwIcon,
  TriangleAlertIcon,
  UploadIcon,
  XIcon,
} from "lucide-react"

import { cn } from "@workspace/ui/lib/utils"
import { Button } from "@workspace/ui/components/button"
import { Progress } from "@workspace/ui/components/progress"

/*
 * File upload.
 *  - Say the rules BEFORE the choice ("PDF, PNG or JPG, up to 10 MB") and name the exact reason
 *    a file was refused ("report.exe isn't a supported type", "photo.png is 14 MB, the limit is
 *    10 MB"). A refused file never blocks the others.
 *  - The drop zone is a real <label> for a real file input: keyboard (Tab, Enter/Space), click,
 *    drag and paste all work, and touch devices get "Choose files" instead of "Drag".
 *  - Each file has its own progress, cancel, retry and remove. Uploads run a few at a time,
 *    in order. Speed is smoothed and the time left is only shown once it is believable
 *    ("Estimating..." first), because a jumping ETA is worse than none.
 *  - Screen readers hear counts ("2 of 3 uploaded"), never per-percent chatter.
 *  - Leaving the page mid-upload asks first. Previews are object URLs and are revoked.
 */

/* ------------------------------------------------------------------ */
/* Helpers                                                             */

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB", "TB"]
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  const value = bytes / 1024 ** exponent
  const digits = exponent === 0 || value >= 10 ? 0 : 1
  return `${value.toFixed(digits)} ${units[exponent]}`
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 1) return "under 1s"
  if (seconds < 60) return `${Math.ceil(seconds)}s`
  if (seconds < 3600) {
    const minutes = Math.floor(seconds / 60)
    const rest = Math.round(seconds % 60)
    return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`
  }
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.round((seconds % 3600) / 60)
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`
}

function labelOfToken(token: string): string {
  const t = token.trim().toLowerCase()
  if (t.startsWith(".")) return t.slice(1).toUpperCase()
  if (t.endsWith("/*")) {
    const kind = t.slice(0, -2)
    if (kind === "image") return "images"
    if (kind === "video") return "videos"
    if (kind === "audio") return "audio files"
    return `${kind} files`
  }
  const subtype = t.split("/")[1] ?? t
  return subtype.replace(/^x-/, "").replace("jpeg", "jpg").toUpperCase()
}

/** ["image/png", ".pdf"] -> "PNG or PDF" */
function describeAccept(accept: readonly string[]): string {
  const labels = [...new Set(accept.map(labelOfToken))]
  if (labels.length <= 1) return labels.join("")
  return `${labels.slice(0, -1).join(", ")} or ${labels[labels.length - 1]}`
}

function matchesAccept(file: File, accept: readonly string[]): boolean {
  const name = file.name.toLowerCase()
  const type = file.type.toLowerCase()
  return accept.some((raw) => {
    const token = raw.trim().toLowerCase()
    if (token.startsWith(".")) return name.endsWith(token)
    if (token.endsWith("/*")) return type.startsWith(token.slice(0, -1))
    return type === token
  })
}

/** Returns why a file is refused, or null when it is fine. */
function validateFile(
  file: File,
  rules: { accept?: readonly string[]; maxSize?: number }
): string | null {
  if (file.size === 0) return `${file.name} is empty.`
  if (rules.accept && rules.accept.length > 0 && !matchesAccept(file, rules.accept)) {
    return `${file.name} isn't a supported type. Use ${describeAccept(rules.accept)}.`
  }
  if (rules.maxSize !== undefined && file.size > rules.maxSize) {
    return `${file.name} is ${formatBytes(file.size)}. The limit is ${formatBytes(rules.maxSize)}.`
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Controller (outside React so uploads survive re-renders)            */

type UploadStatus = "queued" | "uploading" | "done" | "error" | "canceled"

type UploadItem = {
  id: string
  file: File
  status: UploadStatus
  loaded: number
  bytesPerSecond: number | null
  secondsLeft: number | null
  error: string | null
  previewUrl: string | null
  result: unknown
}

type Rejection = { id: string; reason: string }

type UploadFn = (
  file: File,
  control: { onProgress: (loadedBytes: number) => void; signal: AbortSignal }
) => Promise<unknown>

type UploadRules = { accept?: readonly string[]; maxSize?: number; maxFiles?: number }

type UploadState = { items: readonly UploadItem[]; rejections: readonly Rejection[] }

const EMPTY_STATE: UploadState = { items: [], rejections: [] }

function reasonOf(caught: unknown): string {
  return caught instanceof Error && caught.message
    ? caught.message
    : "The upload failed. Check your connection and try again."
}

class UploadController {
  private state: UploadState = EMPTY_STATE
  private listeners = new Set<() => void>()
  private aborts = new Map<string, AbortController>()
  private sequence = 0
  private upload: UploadFn = async () => undefined
  private rules: UploadRules = {}
  private concurrency = 3

  configure(options: { upload: UploadFn; rules: UploadRules; concurrency: number }) {
    this.upload = options.upload
    this.rules = options.rules
    this.concurrency = Math.max(1, options.concurrency)
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  getSnapshot = () => this.state
  getServerSnapshot = () => EMPTY_STATE

  private commit(next: Partial<UploadState>) {
    this.state = { ...this.state, ...next }
    this.listeners.forEach((listener) => listener())
  }

  private patch(id: string, partial: Partial<UploadItem>) {
    this.commit({
      items: this.state.items.map((item) => (item.id === id ? { ...item, ...partial } : item)),
    })
  }

  add = (input: Iterable<File>) => {
    const { accept, maxSize, maxFiles } = this.rules
    const accepted: UploadItem[] = []
    const rejected: Rejection[] = []
    const live = (item: UploadItem) => item.status !== "canceled"
    const sameFile = (a: File, b: File) =>
      a.name === b.name && a.size === b.size && a.lastModified === b.lastModified

    for (const file of input) {
      const problem = validateFile(file, { accept, maxSize })
      const taken = [...this.state.items.filter(live), ...accepted]
      if (problem) {
        rejected.push({ id: `r-${++this.sequence}`, reason: problem })
      } else if (taken.some((item) => sameFile(item.file, file))) {
        rejected.push({ id: `r-${++this.sequence}`, reason: `${file.name} is already in the list.` })
      } else if (maxFiles !== undefined && taken.length >= maxFiles) {
        rejected.push({
          id: `r-${++this.sequence}`,
          reason: `Up to ${maxFiles} file${maxFiles === 1 ? "" : "s"} at a time. ${file.name} was not added.`,
        })
      } else {
        accepted.push({
          id: `u-${++this.sequence}`,
          file,
          status: "queued",
          loaded: 0,
          bytesPerSecond: null,
          secondsLeft: null,
          error: null,
          previewUrl:
            file.type.startsWith("image/") && typeof URL.createObjectURL === "function"
              ? URL.createObjectURL(file)
              : null,
          result: undefined,
        })
      }
    }
    this.commit({
      items: [...this.state.items, ...accepted],
      rejections: [...this.state.rejections, ...rejected].slice(-4),
    })
    this.pump()
    return rejected
  }

  private pump() {
    let slots = this.concurrency - this.state.items.filter((i) => i.status === "uploading").length
    for (const item of this.state.items) {
      if (slots <= 0) return
      if (item.status === "queued") {
        slots -= 1
        void this.run(item.id)
      }
    }
  }

  private async run(id: string) {
    const item = this.state.items.find((candidate) => candidate.id === id)
    if (!item) return
    const control = new AbortController()
    this.aborts.set(id, control)
    const startedAt = performance.now()
    let sample = { at: startedAt, loaded: 0 }
    let speed: number | null = null
    let lastEmit = 0
    this.patch(id, {
      status: "uploading",
      loaded: 0,
      error: null,
      bytesPerSecond: null,
      secondsLeft: null,
    })

    const onProgress = (reported: number) => {
      const now = performance.now()
      const size = item.file.size
      const loaded = Math.min(size, Math.max(0, reported))
      const elapsed = (now - sample.at) / 1000
      if (elapsed > 0.25) {
        const instant = (loaded - sample.loaded) / elapsed
        speed = speed === null ? instant : speed * 0.7 + instant * 0.3
        sample = { at: now, loaded }
      }
      if (now - lastEmit < 100 && loaded < size) return
      lastEmit = now
      const total = (now - startedAt) / 1000
      const secondsLeft =
        speed !== null && speed > 0 && total > 1 && loaded > 0 ? (size - loaded) / speed : null
      this.patch(id, { loaded, bytesPerSecond: speed, secondsLeft })
    }

    try {
      const result = await this.upload(item.file, { onProgress, signal: control.signal })
      if (control.signal.aborted) return
      this.patch(id, { status: "done", loaded: item.file.size, secondsLeft: null, result })
    } catch (caught) {
      if (control.signal.aborted) return
      this.patch(id, { status: "error", error: reasonOf(caught), secondsLeft: null })
    } finally {
      this.aborts.delete(id)
      this.pump()
    }
  }

  cancel = (id: string) => {
    this.aborts.get(id)?.abort()
    const item = this.state.items.find((candidate) => candidate.id === id)
    if (item && (item.status === "uploading" || item.status === "queued")) {
      this.patch(id, { status: "canceled", secondsLeft: null })
    }
    this.pump()
  }

  retry = (id: string) => {
    const item = this.state.items.find((candidate) => candidate.id === id)
    if (!item || (item.status !== "error" && item.status !== "canceled")) return
    this.patch(id, { status: "queued", error: null, loaded: 0 })
    this.pump()
  }

  remove = (id: string) => {
    this.aborts.get(id)?.abort()
    const item = this.state.items.find((candidate) => candidate.id === id)
    if (item?.previewUrl) URL.revokeObjectURL(item.previewUrl)
    this.commit({ items: this.state.items.filter((candidate) => candidate.id !== id) })
    this.pump()
  }

  clearFinished = () => {
    for (const item of this.state.items) {
      if (item.status === "done" || item.status === "canceled" || item.status === "error") {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
      }
    }
    this.commit({
      items: this.state.items.filter(
        (item) => item.status === "uploading" || item.status === "queued"
      ),
    })
  }

  dismissRejections = () => this.commit({ rejections: [] })

  dispose() {
    this.aborts.forEach((control) => control.abort())
    this.aborts.clear()
    for (const item of this.state.items) {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl)
    }
  }
}

function useUploads({
  upload,
  accept,
  maxSize,
  maxFiles,
  concurrency = 3,
}: UploadRules & {
  /** Performs one upload. Call `onProgress(bytesSent)`; honour `signal`; reject to fail. */
  upload: UploadFn
  concurrency?: number
}) {
  const [controller] = React.useState(() => new UploadController())

  React.useEffect(() => {
    controller.configure({ upload, rules: { accept, maxSize, maxFiles }, concurrency })
  })
  React.useEffect(() => () => controller.dispose(), [controller])

  const state = React.useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getServerSnapshot
  )
  const uploading = state.items.some(
    (item) => item.status === "uploading" || item.status === "queued"
  )

  React.useEffect(() => {
    if (!uploading) return
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", guard)
    return () => window.removeEventListener("beforeunload", guard)
  }, [uploading])

  return {
    items: state.items,
    rejections: state.rejections,
    uploading,
    accept,
    maxSize,
    add: controller.add,
    cancel: controller.cancel,
    retry: controller.retry,
    remove: controller.remove,
    clearFinished: controller.clearFinished,
    dismissRejections: controller.dismissRejections,
  }
}

type Uploads = ReturnType<typeof useUploads>

/* ------------------------------------------------------------------ */
/* Drop zone                                                           */

function hasFiles(event: React.DragEvent) {
  return Array.from(event.dataTransfer.types).includes("Files")
}

function FileDropzone({
  onFiles,
  accept,
  maxSize,
  multiple = true,
  disabled = false,
  disabledReason,
  hint,
  className,
}: {
  onFiles: (files: File[]) => void
  accept?: readonly string[]
  maxSize?: number
  multiple?: boolean
  disabled?: boolean
  /** Written in the zone while it is disabled, so nobody has to guess. */
  disabledReason?: string
  /** Overrides the generated "PDF or PNG, up to 10 MB". */
  hint?: string
  className?: string
}) {
  const inputId = React.useId()
  const hintId = React.useId()
  const depth = React.useRef(0)
  const [dragging, setDragging] = React.useState(false)

  const generated = [
    accept && accept.length > 0 ? describeAccept(accept) : null,
    maxSize !== undefined ? `up to ${formatBytes(maxSize)}` : null,
  ]
    .filter(Boolean)
    .join(", ")

  function take(list: FileList | null | undefined) {
    if (disabled || !list || list.length === 0) return
    const files = Array.from(list)
    onFiles(multiple ? files : files.slice(0, 1))
  }

  return (
    <div
      data-slot="file-dropzone"
      data-dragging={dragging ? "true" : undefined}
      className={cn("relative", className)}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        depth.current += 1
        if (!disabled) setDragging(true)
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = disabled ? "none" : "copy"
      }}
      onDragLeave={() => {
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setDragging(false)
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return
        event.preventDefault()
        depth.current = 0
        setDragging(false)
        take(event.dataTransfer.files)
      }}
      onPaste={(event) => {
        if (event.clipboardData.files.length === 0) return
        event.preventDefault()
        take(event.clipboardData.files)
      }}
    >
      <input
        id={inputId}
        type="file"
        className="peer sr-only"
        multiple={multiple}
        accept={accept?.join(",")}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={(event) => {
          take(event.target.files)
          event.target.value = ""
        }}
      />
      <label
        htmlFor={inputId}
        className={cn(
          "flex flex-col items-center gap-1.5 rounded-card border border-dashed px-4 py-8 text-center transition-[border-color,background-color] duration-(--duration-fast)",
          "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring",
          disabled
            ? "cursor-not-allowed border-border bg-secondary text-subtle"
            : dragging
              ? "cursor-copy border-primary bg-selection"
              : "cursor-pointer border-border-strong bg-card ready:hover:border-foreground/50 ready:hover:bg-muted"
        )}
      >
        <UploadIcon aria-hidden="true" className="size-5 text-muted-foreground" />
        <span className="text-sm font-medium">
          {dragging ? (
            "Drop to add"
          ) : (
            <>
              <span className="pointer-coarse:hidden">
                Drag files here or{" "}
                <span className="text-link underline underline-offset-4">
                  choose {multiple ? "files" : "a file"}
                </span>
              </span>
              <span className="hidden text-link underline underline-offset-4 pointer-coarse:inline">
                Choose {multiple ? "files" : "a file"}
              </span>
            </>
          )}
        </span>
        <span id={hintId} className="text-xs text-muted-foreground">
          {disabled && disabledReason ? disabledReason : (hint ?? generated)}
        </span>
      </label>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Queue                                                               */

/** The image itself, or the file glyph when there is no preview or the image won't decode. */
function Thumbnail({ url }: { url: string | null }) {
  const [broken, setBroken] = React.useState(false)
  if (!url || broken) return <FileIcon aria-hidden="true" className="size-4" />
  return <img src={url} alt="" className="size-full object-cover" onError={() => setBroken(true)} />
}

function UploadRow({ item, uploads }: { item: UploadItem; uploads: Uploads }) {
  const percent = item.file.size > 0 ? Math.round((item.loaded / item.file.size) * 100) : 0
  const running = item.status === "uploading" || item.status === "queued"
  return (
    <li data-slot="upload-row" data-status={item.status} className="flex items-center gap-3 p-3">
      <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-control border border-border bg-secondary text-muted-foreground">
        <Thumbnail url={item.previewUrl} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-sm font-medium" title={item.file.name}>
          {item.file.name}
        </p>
        <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          {item.status === "queued" ? "Waiting to start" : null}
          {item.status === "uploading" ? (
            <>
              <span className="tabular-nums">
                {formatBytes(item.loaded)} of {formatBytes(item.file.size)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {item.secondsLeft !== null ? `${formatDuration(item.secondsLeft)} left` : "Estimating…"}
              </span>
            </>
          ) : null}
          {item.status === "done" ? (
            <>
              <CheckIcon aria-hidden="true" className="size-3.5 text-success" />
              <span>Uploaded · {formatBytes(item.file.size)}</span>
            </>
          ) : null}
          {item.status === "error" ? (
            <>
              <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0 text-warning" />
              <span className="text-foreground">{item.error}</span>
            </>
          ) : null}
          {item.status === "canceled" ? "Canceled" : null}
        </p>
        {running ? (
          <Progress
            value={item.status === "queued" ? 0 : percent}
            aria-label={`Uploading ${item.file.name}`}
          />
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {item.status === "error" || item.status === "canceled" ? (
          <Button variant="outline" size="sm" onClick={() => uploads.retry(item.id)}>
            <RotateCwIcon data-icon="inline-start" />
            Retry
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`${running ? "Cancel upload of" : "Remove"} ${item.file.name}`}
          onClick={() => (running ? uploads.cancel(item.id) : uploads.remove(item.id))}
        >
          <XIcon />
        </Button>
      </div>
    </li>
  )
}

function UploadQueue({ uploads, className }: { uploads: Uploads; className?: string }) {
  const { items, rejections } = uploads
  if (items.length === 0 && rejections.length === 0) return null

  const done = items.filter((item) => item.status === "done").length
  const failed = items.filter((item) => item.status === "error").length
  const running = items.filter(
    (item) => item.status === "uploading" || item.status === "queued"
  ).length
  const finished = items.length - running
  const summary =
    running > 0
      ? `Uploading ${running} file${running === 1 ? "" : "s"}. ${done} of ${items.length} done.`
      : failed > 0
        ? `${done} uploaded. ${failed} failed.`
        : items.length > 0
          ? `${done} of ${items.length} uploaded.`
          : ""

  return (
    <div data-slot="upload-queue" className={cn("flex flex-col gap-3", className)}>
      {rejections.length > 0 ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-card border border-warning/40 bg-warning/10 p-3 text-sm"
        >
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-warning" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              {rejections.length === 1 ? "A file wasn't added" : `${rejections.length} files weren't added`}
            </p>
            <ul className="mt-0.5 flex flex-col gap-0.5 text-muted-foreground">
              {rejections.map((rejection) => (
                <li key={rejection.id}>{rejection.reason}</li>
              ))}
            </ul>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Dismiss"
            onClick={uploads.dismissRejections}
          >
            <XIcon />
          </Button>
        </div>
      ) : null}
      {items.length > 0 ? (
        <>
          <p role="status" className="text-sm text-muted-foreground tabular-nums">
            {summary}
          </p>
          <ul className="flex flex-col divide-y divide-border rounded-card border border-border bg-card">
            {items.map((item) => (
              <UploadRow key={item.id} item={item} uploads={uploads} />
            ))}
          </ul>
          {finished > 0 ? (
            <Button variant="ghost" size="sm" className="self-start" onClick={uploads.clearFinished}>
              Clear finished
            </Button>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

export {
  useUploads,
  FileDropzone,
  UploadQueue,
  formatBytes,
  formatDuration,
  describeAccept,
  validateFile,
}
export type { UploadItem, UploadFn, UploadStatus, Uploads }
