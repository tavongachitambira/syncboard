"use client"

import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type Ref,
} from "react"
import {
  createCommentSchema,
  type CommentResponse,
  type CreateCommentInput,
  type UserRole,
} from "@workspace/shared"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@components/alert-dialog"
import { Avatar, AvatarFallback, getInitials } from "@components/avatar"
import { Banner } from "@components/banner"
import { Button } from "@components/button"
import { Field, FieldError, FieldLabel } from "@components/field"
import { Shortcut } from "@components/kbd"
import { SkeletonText } from "@components/skeleton"
import { toast } from "@components/sonner"
import { Textarea } from "@components/textarea"
import type { useResource } from "@/hooks/use-resource"
import { ApiError } from "@/lib/api"
import { createComment, deleteComment, updateComment } from "./api"
import { describeError, formatDateTime } from "./format"
import { canDeleteComment, canEditComment, canRespond } from "./permissions"

type Viewer = { id: string; role: UserRole }

// The API's own rules, said in words a person can act on. Creating and editing
// share them.
function checkContent(
  text: string
): { input: CreateCommentInput } | { problem: string } {
  const parsed = createCommentSchema.safeParse({ content: text })
  if (parsed.success) return { input: parsed.data }
  const limit = createCommentSchema.shape.content.maxLength
  return {
    problem:
      text.trim() === ""
        ? "Write something first."
        : `A comment can be up to ${limit?.toLocaleString("en-US")} characters.`,
  }
}

// A refusal says why. No answer, or a failing server, leaves it unknown whether
// the change landed, so don't claim either.
function describeFailure(error: unknown, unknown: string): string {
  return !(error instanceof ApiError) || error.status >= 500
    ? unknown
    : describeError(error)
}

// Already deleted. The code is the API's; shared ErrorCode doesn't list it.
function isGone(error: unknown): boolean {
  return error instanceof ApiError && error.code === "COMMENT_NOT_FOUND"
}

function withComment(
  comments: CommentResponse[],
  saved: CommentResponse
): CommentResponse[] {
  return comments.some((comment) => comment.id === saved.id)
    ? comments.map((comment) => (comment.id === saved.id ? saved : comment))
    : [...comments, saved]
}

// Enter writes a new line; with Ctrl or Command it sends.
function isSendKey(event: KeyboardEvent): boolean {
  return event.key === "Enter" && (event.metaKey || event.ctrlKey)
}

function CommentBox({
  label,
  hideLabel = false,
  value,
  readOnly,
  problem,
  boxRef,
  onChange,
  onKeyDown,
}: {
  label: string
  hideLabel?: boolean
  value: string
  readOnly: boolean
  problem: string | null
  boxRef: Ref<HTMLTextAreaElement>
  onChange: (value: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
}) {
  const id = useId()
  const problemId = `${id}-problem`

  return (
    <Field data-invalid={problem !== null}>
      <FieldLabel htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
        {label}
      </FieldLabel>
      <Textarea
        ref={boxRef}
        id={id}
        rows={3}
        className="max-h-80"
        value={value}
        readOnly={readOnly}
        aria-invalid={problem !== null}
        aria-describedby={problem ? problemId : undefined}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {problem ? <FieldError id={problemId}>{problem}</FieldError> : null}
    </Field>
  )
}

function Composer({
  incidentId,
  onPosted,
  onFailed,
}: {
  incidentId: string
  onPosted: (comment: CommentResponse) => void
  onFailed: () => void
}) {
  const [text, setText] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [posting, setPosting] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)

  async function post() {
    if (posting) return
    const checked = checkContent(text)
    if ("problem" in checked) {
      setProblem(checked.problem)
      box.current?.focus()
      return
    }
    setPosting(true)
    setFailure(null)
    try {
      onPosted(await createComment(incidentId, checked.input))
      setText("")
    } catch (error) {
      setFailure(
        describeFailure(
          error,
          "We couldn't confirm your comment was posted. Check the comments above before posting it again."
        )
      )
      onFailed()
    } finally {
      setPosting(false)
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    void post()
  }

  return (
    <form noValidate className="flex flex-col gap-2" onSubmit={onSubmit}>
      <CommentBox
        label="Add a comment"
        value={text}
        readOnly={posting}
        problem={problem}
        boxRef={box}
        onChange={(value) => {
          setText(value)
          setProblem(null)
        }}
        onKeyDown={(event) => {
          if (!isSendKey(event)) return
          event.preventDefault()
          void post()
        }}
      />
      {failure ? (
        <Banner variant="error" onDismiss={() => setFailure(null)}>
          {failure}
        </Banner>
      ) : null}
      <div className="flex items-center justify-end gap-3">
        <p className="hidden items-center gap-1.5 text-xs text-muted-foreground pointer-fine:flex">
          <Shortcut keys={["mod", "enter"]} /> to post
        </p>
        <Button
          type="submit"
          size="sm"
          loading={posting}
          loadingLabel="Posting…"
        >
          Comment
        </Button>
      </div>
    </form>
  )
}

function Editor({
  comment,
  removed,
  onSaved,
  onFailed,
  onClose,
}: {
  comment: CommentResponse
  removed: boolean
  onSaved: (comment: CommentResponse) => void
  onFailed: () => void
  onClose: () => void
}) {
  const [text, setText] = useState(comment.content)
  const [problem, setProblem] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const element = box.current
    element?.focus()
    element?.setSelectionRange(element.value.length, element.value.length)
  }, [])

  async function save() {
    if (saving || removed) return
    const checked = checkContent(text)
    if ("problem" in checked) {
      setProblem(checked.problem)
      box.current?.focus()
      return
    }
    if (checked.input.content === comment.content) return onClose()
    setSaving(true)
    setFailure(null)
    try {
      onSaved(
        await updateComment(comment.incidentId, comment.id, checked.input)
      )
      onClose()
    } catch (error) {
      // Gone: the list will say so, and this editor with it.
      if (!isGone(error)) {
        setFailure(
          describeFailure(
            error,
            "We couldn't confirm your edit was saved. Save again to be sure."
          )
        )
      }
      onFailed()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {removed ? (
        <Banner variant="warning">
          This comment was deleted while you were editing it. Copy your text if
          you want to post it again.
        </Banner>
      ) : null}
      <CommentBox
        label="Edit your comment"
        hideLabel
        value={text}
        readOnly={saving || removed}
        problem={problem}
        boxRef={box}
        onChange={(value) => {
          setText(value)
          setProblem(null)
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !saving) {
            event.preventDefault()
            onClose()
          } else if (isSendKey(event)) {
            event.preventDefault()
            void save()
          }
        }}
      />
      {failure ? <Banner variant="error">{failure}</Banner> : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onClose}>
          {removed ? "Discard" : "Cancel"}
        </Button>
        {removed ? null : (
          <Button
            size="sm"
            loading={saving}
            loadingLabel="Saving…"
            onClick={() => void save()}
          >
            Save
          </Button>
        )}
      </div>
    </div>
  )
}

function DeleteButton({
  label,
  onDelete,
  onLeave,
}: {
  label: string
  onDelete: () => Promise<void>
  /** Takes focus when the dialog closes on a comment that is about to go. */
  onLeave: () => void
}) {
  const [deleting, setDeleting] = useState(false)
  const confirmed = useRef(false)

  async function confirm() {
    if (deleting) return
    confirmed.current = true
    setDeleting(true)
    try {
      await onDelete()
    } finally {
      setDeleting(false)
    }
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground"
          aria-label={label}
          loading={deleting}
          loadingLabel="Deleting…"
        >
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent
        tone="destructive"
        onCloseAutoFocus={(event) => {
          if (!confirmed.current) return
          confirmed.current = false
          // The button that opened this leaves along with its comment.
          event.preventDefault()
          onLeave()
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this comment?</AlertDialogTitle>
          <AlertDialogDescription>
            It&apos;s removed for everyone, and can&apos;t be brought back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep comment</AlertDialogCancel>
          <AlertDialogAction onClick={() => void confirm()}>
            Delete comment
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function CommentItem({
  comment,
  viewer,
  editing,
  removed,
  onEdit,
  onClose,
  onSaved,
  onDelete,
  onLeave,
  onFailed,
}: {
  comment: CommentResponse
  viewer: Viewer
  editing: boolean
  removed: boolean
  onEdit: () => void
  onClose: () => void
  onSaved: (comment: CommentResponse) => void
  onDelete: () => Promise<void>
  onLeave: () => void
  onFailed: () => void
}) {
  const editButton = useRef<HTMLButtonElement>(null)
  const refocus = useRef(false)
  const mine = comment.author.id === viewer.id
  const editable = canEditComment(viewer, comment)
  const deletable = canDeleteComment(viewer, comment)
  const when = formatDateTime(comment.createdAt)
  const whose = mine ? "your" : `${comment.author.displayName}'s`

  useEffect(() => {
    if (editing || !refocus.current) return
    refocus.current = false
    editButton.current?.focus()
  }, [editing])

  return (
    <li className="flex gap-2.5">
      <Avatar size="sm" aria-hidden="true">
        <AvatarFallback seed={comment.author.id}>
          {getInitials(comment.author.displayName)}
        </AvatarFallback>
      </Avatar>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium break-words">
            {comment.author.displayName}
          </span>
          <time
            dateTime={comment.createdAt}
            className="text-xs text-muted-foreground"
          >
            {when}
          </time>
        </p>
        {editing ? (
          <Editor
            comment={comment}
            removed={removed}
            onSaved={onSaved}
            onFailed={onFailed}
            onClose={() => {
              refocus.current = true
              onClose()
            }}
          />
        ) : (
          <>
            <p className="text-sm wrap-anywhere whitespace-pre-wrap">
              {comment.content}
            </p>
            {editable || deletable ? (
              <div className="-ms-2 flex gap-1">
                {editable ? (
                  <Button
                    ref={editButton}
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground"
                    aria-label={`Edit your comment from ${when}`}
                    onClick={onEdit}
                  >
                    Edit
                  </Button>
                ) : null}
                {deletable ? (
                  <DeleteButton
                    label={`Delete ${whose} comment from ${when}`}
                    onDelete={onDelete}
                    onLeave={onLeave}
                  />
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    </li>
  )
}

export function IncidentComments({
  incidentId,
  comments,
  viewer,
  onPosted,
}: {
  incidentId: string
  comments: ReturnType<typeof useResource<CommentResponse[]>>
  viewer: Viewer
  /** A new comment shows on the timeline too. */
  onPosted: () => void
}) {
  // Copies of the ones being edited, so that what was typed survives if someone
  // else deletes one meanwhile.
  const [editing, setEditing] = useState<CommentResponse[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const section = useRef<HTMLDivElement>(null)
  const list = comments.data

  const has = (all: CommentResponse[], id: string) =>
    all.some((comment) => comment.id === id)
  const deleted = list
    ? editing.filter((comment) => !has(list, comment.id))
    : []
  const shown =
    list && deleted.length > 0
      ? [...list, ...deleted].sort((a, b) =>
          a.createdAt.localeCompare(b.createdAt)
        )
      : list
  const focusSection = () => section.current?.focus()

  function put(comment: CommentResponse) {
    comments.update((current) => withComment(current, comment))
  }

  // What is on screen may be wrong now.
  function failed() {
    comments.reload()
  }

  // Never fails: says here what happened.
  async function remove(comment: CommentResponse) {
    const drop = () =>
      comments.update((current) =>
        current.filter((other) => other.id !== comment.id)
      )
    setNotice(null)
    try {
      await deleteComment(incidentId, comment.id)
      drop()
      toast.success("Comment deleted")
    } catch (error) {
      if (isGone(error)) {
        drop()
        setNotice("That comment had already been deleted.")
        return
      }
      setNotice(
        describeFailure(
          error,
          "We couldn't confirm the comment was deleted. The latest comments are shown."
        )
      )
      failed()
    }
  }

  return (
    <div
      ref={section}
      tabIndex={-1}
      className="flex flex-col gap-4 rounded-control focus-ring"
    >
      {notice ? (
        <Banner variant="error" onDismiss={() => setNotice(null)}>
          {notice}
        </Banner>
      ) : null}

      {shown ? (
        shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No comments yet.</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {shown.map((comment) => {
              const gone = has(deleted, comment.id)
              return (
                <CommentItem
                  key={comment.id}
                  comment={comment}
                  viewer={viewer}
                  editing={has(editing, comment.id)}
                  removed={gone}
                  onEdit={() => setEditing((open) => [...open, comment])}
                  onClose={() => {
                    setEditing((open) =>
                      open.filter((other) => other.id !== comment.id)
                    )
                    // A deleted comment leaves along with its editor.
                    if (gone) focusSection()
                  }}
                  onSaved={put}
                  onDelete={() => remove(comment)}
                  onLeave={focusSection}
                  onFailed={failed}
                />
              )
            })}
          </ol>
        )
      ) : comments.error ? null : (
        <div aria-busy="true">
          <span className="sr-only" role="status">
            Loading comments
          </span>
          <SkeletonText lines={3} />
        </div>
      )}
      {comments.error ? (
        <Banner
          variant="error"
          action={
            <Button variant="outline" size="sm" onClick={comments.reload}>
              Retry
            </Button>
          }
        >
          Couldn&apos;t load the comments.
        </Banner>
      ) : null}

      {!canRespond(viewer.role) ? (
        <p className="text-sm text-muted-foreground">
          You have view-only access, so you can&apos;t comment.
        </p>
      ) : list || comments.error ? (
        <Composer
          incidentId={incidentId}
          onPosted={(comment) => {
            put(comment)
            onPosted()
          }}
          onFailed={() => {
            failed()
            // It may have landed after all.
            onPosted()
          }}
        />
      ) : null}
    </div>
  )
}
