"use client"

import { useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { zodResolver } from "@hookform/resolvers/zod"
import {
  Controller,
  useForm,
  type FieldError as FormError,
} from "react-hook-form"
import type { z } from "zod"
import {
  createIncidentSchema,
  ErrorCode,
  Severity,
  type CreateIncidentInput,
  type ServiceResponse,
  type UserResponse,
} from "@workspace/shared"
import { Banner } from "@components/banner"
import { Button } from "@components/button"
import { Card, CardContent, CardFooter } from "@components/card"
import { Checkbox } from "@components/checkbox"
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@components/field"
import { Input } from "@components/input"
import { RadioCard, RadioGroup } from "@components/radio-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@components/select"
import { SkeletonText } from "@components/skeleton"
import { toast } from "@components/sonner"
import { SEVERITY_LABEL } from "@components/status"
import { useReveal } from "@/hooks/use-reveal"
import { ApiError } from "@/lib/api"
import { createIncident } from "./api"
import { incidentHref } from "./incident-table"
import { canRespond } from "./permissions"

type Values = z.input<typeof createIncidentSchema>

type Failure = {
  variant: "error" | "warning"
  title: string
  message: string
}

// The schema's own messages are written for developers, so the form words its
// own. A message from the server is shown as it is.
function errorsFor(error: FormError | undefined, fallback: string) {
  if (!error) return undefined
  return [{ message: error.type === "server" ? error.message : fallback }]
}

export function NewIncidentForm({
  currentUserId,
  services,
  members,
  membersFailed,
  onReloadServices,
  onReloadMembers,
}: {
  currentUserId: string
  services: readonly ServiceResponse[]
  members: readonly UserResponse[] | undefined
  membersFailed: boolean
  onReloadServices: () => void
  onReloadMembers: () => void
}) {
  const router = useRouter()
  const [failure, setFailure] = useState<Failure | null>(null)
  // One key per distinct request: resending the same details reuses it, so a
  // retry after a lost answer can't open a second incident.
  const attempt = useRef({ body: "", key: "" })
  // Focus stays on the Create button, ready for another try.
  const banner = useReveal<HTMLDivElement>(failure)

  const form = useForm<Values, unknown, CreateIncidentInput>({
    resolver: zodResolver(createIncidentSchema),
    mode: "onTouched",
    reValidateMode: "onChange",
    defaultValues: {
      title: "",
      serviceId: services.length === 1 ? (services[0]?.id ?? "") : "",
      assignees: [],
    },
  })
  const { errors, isSubmitting } = form.formState

  function report(error: unknown) {
    // No answer, a server-side failure, or the first try still running: the
    // incident may or may not exist yet. Sending it again is safe either way.
    if (
      !(error instanceof ApiError) ||
      error.status >= 500 ||
      error.code === ErrorCode.REQUEST_IN_PROGRESS
    ) {
      setFailure({
        variant: "warning",
        title: "We couldn't confirm the incident was created",
        message:
          "Press Create incident again. Sending the same details won't open a second one.",
      })
      return
    }

    if (error.code === ErrorCode.SERVICE_NOT_FOUND) {
      form.setValue("serviceId", "")
      form.setError(
        "serviceId",
        {
          type: "server",
          message: "That service no longer exists. Choose another.",
        },
        { shouldFocus: true }
      )
      onReloadServices()
      return
    }

    // Someone picked here has since left the organization.
    if (error.code === "INVALID_ASSIGNEE") {
      form.setValue("assignees", [])
      onReloadMembers()
    }

    setFailure({
      variant: "error",
      title: "The incident wasn't created",
      message: error.message,
    })
  }

  async function create(input: CreateIncidentInput) {
    setFailure(null)
    // Sorted, so ticking the same people in another order is the same request.
    const request = { ...input, assignees: [...input.assignees].sort() }
    const body = JSON.stringify(request)
    if (attempt.current.body !== body) {
      attempt.current = { body, key: crypto.randomUUID() }
    }
    try {
      const incident = await createIncident(request, attempt.current.key)
      toast.success("Incident created")
      router.replace(incidentHref(incident.id))
    } catch (error) {
      report(error)
    }
  }

  const responders = members?.filter((member) => canRespond(member.role))

  return (
    <Card>
      <CardContent>
        <form
          id="new-incident"
          noValidate
          aria-label="New incident"
          onSubmit={(event) => {
            // Enter in a field must not send a second copy while one is going.
            if (isSubmitting) return event.preventDefault()
            void form.handleSubmit(create)(event)
          }}
        >
          <FieldGroup>
            {failure ? (
              <Banner
                ref={banner}
                variant={failure.variant}
                title={failure.title}
                className="scroll-mt-20"
              >
                {failure.message}
              </Banner>
            ) : null}

            <Field data-invalid={errors.title !== undefined}>
              <FieldLabel htmlFor="incident-title">Title</FieldLabel>
              <Input
                id="incident-title"
                autoComplete="off"
                maxLength={255}
                placeholder="Payments API is timing out"
                aria-required
                aria-invalid={errors.title !== undefined}
                aria-describedby={
                  errors.title ? "incident-title-error" : undefined
                }
                {...form.register("title")}
              />
              <FieldError
                id="incident-title-error"
                errors={errorsFor(errors.title, "Enter a title.")}
              />
            </Field>

            <Controller
              control={form.control}
              name="severity"
              render={({ field, fieldState }) => (
                <FieldSet>
                  <FieldLegend
                    id="incident-severity"
                    variant="label"
                    className={
                      fieldState.invalid ? "text-destructive" : undefined
                    }
                  >
                    Severity
                  </FieldLegend>
                  <RadioGroup
                    ref={field.ref}
                    value={field.value ?? ""}
                    onValueChange={field.onChange}
                    aria-labelledby="incident-severity"
                    aria-required
                    aria-invalid={fieldState.invalid}
                    aria-describedby={
                      fieldState.invalid ? "incident-severity-error" : undefined
                    }
                    className="grid-cols-2 sm:grid-cols-4"
                  >
                    {Object.values(Severity).map((severity) => (
                      <RadioCard
                        key={severity}
                        value={severity}
                        title={SEVERITY_LABEL[severity]}
                      />
                    ))}
                  </RadioGroup>
                  <FieldError
                    id="incident-severity-error"
                    errors={errorsFor(fieldState.error, "Choose a severity.")}
                  />
                </FieldSet>
              )}
            />

            <Controller
              control={form.control}
              name="serviceId"
              render={({ field, fieldState }) => (
                <Field data-invalid={fieldState.invalid}>
                  <FieldLabel htmlFor="incident-service">Service</FieldLabel>
                  {/* No onBlur: opening the list moves focus off the trigger,
                      which would flag the field while it is being filled in. */}
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger
                      id="incident-service"
                      ref={field.ref}
                      aria-required
                      aria-invalid={fieldState.invalid}
                      aria-describedby={
                        fieldState.invalid
                          ? "incident-service-error"
                          : undefined
                      }
                    >
                      <SelectValue placeholder="Choose a service" />
                    </SelectTrigger>
                    <SelectContent>
                      {services.map((service) => (
                        <SelectItem key={service.id} value={service.id}>
                          {service.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FieldError
                    id="incident-service-error"
                    errors={errorsFor(fieldState.error, "Choose a service.")}
                  />
                </Field>
              )}
            />

            <Controller
              control={form.control}
              name="assignees"
              render={({ field }) => {
                const chosen = field.value ?? []
                return (
                  <FieldSet>
                    <FieldLegend variant="label">
                      Assign engineers{" "}
                      <span className="font-normal text-muted-foreground">
                        (optional)
                      </span>
                    </FieldLegend>
                    {responders ? (
                      <div className="flex max-h-56 flex-col gap-3 overflow-y-auto p-1">
                        {responders.map((member) => (
                          <Field key={member.id} orientation="horizontal">
                            <Checkbox
                              id={`assignee-${member.id}`}
                              checked={chosen.includes(member.id)}
                              onCheckedChange={(checked) =>
                                field.onChange(
                                  checked === true
                                    ? [...chosen, member.id]
                                    : chosen.filter((id) => id !== member.id)
                                )
                              }
                            />
                            <FieldLabel
                              htmlFor={`assignee-${member.id}`}
                              className="font-normal"
                            >
                              {member.displayName}
                              {member.id === currentUserId ? " (you)" : ""}
                            </FieldLabel>
                          </Field>
                        ))}
                      </div>
                    ) : membersFailed ? (
                      <Banner
                        variant="error"
                        action={
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={onReloadMembers}
                          >
                            Retry
                          </Button>
                        }
                      >
                        Couldn&apos;t load your team. You can still create the
                        incident without assigning anyone.
                      </Banner>
                    ) : (
                      <div aria-busy="true">
                        <span className="sr-only" role="status">
                          Loading your team
                        </span>
                        <SkeletonText lines={2} />
                      </div>
                    )}
                  </FieldSet>
                )
              }}
            />
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <Button asChild variant="outline">
          <Link href="/dashboard/incidents">Cancel</Link>
        </Button>
        <Button
          type="submit"
          form="new-incident"
          loading={isSubmitting}
          loadingLabel="Creating…"
        >
          Create incident
        </Button>
      </CardFooter>
    </Card>
  )
}
