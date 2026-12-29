"use client"

import Link from "next/link"
import { zodResolver } from "@hookform/resolvers/zod"
import { ArrowLeftIcon, ServerIcon } from "lucide-react"
import { useForm } from "react-hook-form"
import type { z } from "zod"
import {
  createServiceSchema,
  type CreateServiceInput,
  type ServiceResponse,
} from "@workspace/shared"
import { Button } from "@components/button"
import { Card, CardContent, CardHeader } from "@components/card"
import { EmptyState } from "@components/empty-state"
import { ErrorState } from "@components/error-state"
import { Field, FieldError, FieldLabel } from "@components/field"
import { Input } from "@components/input"
import { SkeletonText } from "@components/skeleton"
import { useSession } from "@/features/dashboard/session"
import { useResource } from "@/hooks/use-resource"
import { ApiError } from "@/lib/api"
import { createService, listMembers, listServices } from "./api"
import { describeError } from "./format"
import { NewIncidentForm } from "./new-incident-form"
import { canManageServices, canRespond } from "./permissions"

export function NewIncident() {
  const { user } = useSession()

  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      <Link
        href="/dashboard/incidents"
        className="inline-flex items-center gap-1 self-start rounded-sm text-sm text-muted-foreground focus-ring hover:text-foreground"
      >
        <ArrowLeftIcon aria-hidden className="size-4" />
        All incidents
      </Link>
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">New incident</h1>
        <p className="text-sm text-muted-foreground">
          Say what is wrong, how bad it is and which service it affects.
        </p>
      </header>
      {canRespond(user.role) ? (
        <NewIncidentLoader />
      ) : (
        <ErrorState
          title="You have view-only access"
          description="Ask an engineer or admin to open the incident."
        />
      )}
    </div>
  )
}

// Loads what the form chooses from. Only services are required.
function NewIncidentLoader() {
  const { user } = useSession()
  const services = useResource("services", listServices)
  const members = useResource("members", listMembers)

  if (!services.data) {
    return services.error ? (
      <ErrorState
        title="We couldn't load your services"
        description={describeError(services.error)}
        action={<Button onClick={services.reload}>Try again</Button>}
      />
    ) : (
      <Card aria-busy="true">
        <CardContent>
          <span className="sr-only" role="status">
            Loading the form
          </span>
          <SkeletonText lines={6} />
        </CardContent>
      </Card>
    )
  }

  if (services.data.length === 0) {
    return canManageServices(user.role) ? (
      <FirstService
        onAdded={(service) => services.setData([service])}
        onFailed={services.reload}
      />
    ) : (
      <EmptyState
        icon={<ServerIcon />}
        title="No services yet"
        description="Every incident belongs to a service. Ask an admin to add one."
        action={<Button onClick={services.reload}>Check again</Button>}
      />
    )
  }

  return (
    <NewIncidentForm
      currentUserId={user.id}
      services={services.data}
      members={members.data}
      membersFailed={members.error !== undefined}
      onReloadServices={services.reload}
      onReloadMembers={members.reload}
    />
  )
}

// A new organization has no services, and an incident can't exist without one.
function FirstService({
  onAdded,
  onFailed,
}: {
  onAdded: (service: ServiceResponse) => void
  onFailed: () => void
}) {
  const form = useForm<
    z.input<typeof createServiceSchema>,
    unknown,
    CreateServiceInput
  >({
    resolver: zodResolver(createServiceSchema),
    defaultValues: { name: "" },
  })
  const { errors, isSubmitting } = form.formState

  async function add(input: CreateServiceInput) {
    try {
      onAdded(await createService(input))
    } catch (error) {
      form.setError("name", {
        type: "server",
        message:
          error instanceof ApiError ? error.message : describeError(error),
      })
      // It may have been added anyway, by this request or by someone else.
      onFailed()
    }
  }

  return (
    <Card>
      <CardHeader>
        <h2 className="text-base font-semibold">Add your first service</h2>
        <p className="text-sm text-muted-foreground">
          Every incident belongs to a service, such as an API or a database.
        </p>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          aria-label="Add a service"
          className="flex flex-col items-start gap-3"
          onSubmit={(event) => {
            if (isSubmitting) return event.preventDefault()
            void form.handleSubmit(add)(event)
          }}
        >
          <Field data-invalid={errors.name !== undefined}>
            <FieldLabel htmlFor="service-name">Service name</FieldLabel>
            <Input
              id="service-name"
              autoComplete="off"
              maxLength={100}
              placeholder="Payments API"
              aria-required
              aria-invalid={errors.name !== undefined}
              aria-describedby={errors.name ? "service-name-error" : undefined}
              {...form.register("name")}
            />
            <FieldError
              id="service-name-error"
              errors={
                errors.name
                  ? [
                      {
                        message:
                          errors.name.type === "server"
                            ? errors.name.message
                            : "Enter a service name.",
                      },
                    ]
                  : undefined
              }
            />
          </Field>
          <Button type="submit" loading={isSubmitting} loadingLabel="Adding…">
            Add service
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
