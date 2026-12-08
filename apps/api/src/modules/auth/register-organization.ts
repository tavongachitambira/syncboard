import { randomBytes, randomUUID } from "node:crypto"
import { Prisma, type Organization, type User } from "@workspace/db"
import { ErrorCode, type RegisterInput } from "@workspace/shared"
import { ConflictError } from "../../lib/errors.js"
import { unitOfWork } from "../../lib/events.js"
import { hashPassword } from "../../lib/password.js"
import { prisma } from "../../lib/prisma.js"
import { refreshTokens } from "../../lib/redis.js"
import { sagaOrchestrator } from "../../lib/sagas.js"
import { Saga, type SagaStep } from "../../sagas/saga.js"
import { startSession, type AuthSession } from "./session.js"

const MAX_SLUG_ATTEMPTS = 5

function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return slug.length > 0 ? slug : "workspace"
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002"
  )
}

export async function emailExists(email: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  })
  return user !== null
}

export function emailTaken(): ConflictError {
  return new ConflictError(
    "That email address is already registered.",
    ErrorCode.EMAIL_TAKEN
  )
}

// What recovery needs to undo a registration: the ids it created. They are
// chosen before the first step runs, so even a crash inside that step leaves
// something to clean up by. Nothing secret is stored.
export type RegistrationUndo = { organizationId: string; ownerId: string }

type RegistrationContext = RegistrationUndo & {
  organizationName: string
  email: string
  displayName: string
  passwordHash: string
  organization?: Organization
  owner?: User
  session?: AuthSession
}

function restoreUndo(data: unknown): RegistrationUndo | null {
  if (typeof data !== "object" || data === null) return null
  const organizationId: unknown = Reflect.get(data, "organizationId")
  const ownerId: unknown = Reflect.get(data, "ownerId")
  return typeof organizationId === "string" && typeof ownerId === "string"
    ? { organizationId, ownerId }
    : null
}

const createOrganizationAndOwner: SagaStep<
  RegistrationContext,
  RegistrationUndo
> = {
  name: "create-organization-and-owner",

  execute: async (context) => {
    const baseSlug = slugify(context.organizationName)

    // A unique violation is either the email (lost a race with another signup)
    // or the slug (same organization name). Re-check the email to tell which,
    // and retry the slug with a random suffix.
    for (let attempt = 0; attempt < MAX_SLUG_ATTEMPTS; attempt++) {
      const slug =
        attempt === 0
          ? baseSlug
          : `${baseSlug}-${randomBytes(2).toString("hex")}`

      try {
        const created = await unitOfWork.run(async ({ tx }) => {
          const organization = await tx.organization.create({
            data: {
              id: context.organizationId,
              name: context.organizationName,
              slug,
            },
          })
          const owner = await tx.user.create({
            data: {
              id: context.ownerId,
              email: context.email,
              passwordHash: context.passwordHash,
              displayName: context.displayName,
              role: "OWNER",
              organizationId: organization.id,
            },
          })
          return { organization, owner }
        })
        context.organization = created.organization
        context.owner = created.owner
        return
      } catch (error) {
        if (!isUniqueViolation(error)) throw error
        if (await emailExists(context.email)) throw emailTaken()
      }
    }

    throw new ConflictError("Could not create the workspace. Please try again.")
  },

  // Deleting the organization removes its owner with it (cascade). A no-op
  // when the step never got as far as creating anything.
  compensate: async (undo) => {
    await prisma.organization.deleteMany({ where: { id: undo.organizationId } })
  },
}

const openSession: SagaStep<RegistrationContext, RegistrationUndo> = {
  name: "start-session",

  execute: async (context) => {
    const { owner, organization } = context
    if (owner === undefined || organization === undefined) {
      throw new Error("start-session ran before the owner was created")
    }
    context.session = await startSession(owner, organization)
  },

  // Redis holds the refresh token, outside the database transaction that
  // created the owner. Revoking is a no-op if none was stored.
  compensate: async (undo) => {
    await refreshTokens.deleteAll(undo.ownerId)
  },
}

// Recorded last, so an organization is only ever announced once it is fully
// set up. Nothing to compensate: if recording fails nothing was written.
const announceRegistration: SagaStep<RegistrationContext, RegistrationUndo> = {
  name: "announce-registration",

  execute: async (context) => {
    await unitOfWork.run(({ emit }) => {
      emit({
        type: "organization.registered",
        organizationId: context.organizationId,
        aggregateType: "organization",
        aggregateId: context.organizationId,
        actorId: context.ownerId,
        payload: {
          organizationId: context.organizationId,
          ownerId: context.ownerId,
        },
      })
      return Promise.resolve()
    })
  },
}

// Registering an organization touches Postgres (organization and owner) and
// Redis (the first session) and ends in an announcement. No single transaction
// covers all of that, so it is a saga: if a later step fails, the earlier ones
// are undone and the person can simply try again, instead of being left with an
// account they were told does not exist.
export const registerOrganizationSaga = new Saga<
  RegistrationContext,
  RegistrationUndo
>(
  "register-organization",
  [createOrganizationAndOwner, openSession, announceRegistration],
  restoreUndo
)

export async function registerOrganization(
  input: RegisterInput
): Promise<AuthSession> {
  // The common rejection, answered before any saga exists.
  if (await emailExists(input.email)) throw emailTaken()

  const undo: RegistrationUndo = {
    organizationId: randomUUID(),
    ownerId: randomUUID(),
  }
  const context: RegistrationContext = {
    ...undo,
    organizationName: input.organizationName,
    email: input.email,
    displayName: input.displayName,
    passwordHash: await hashPassword(input.password),
  }

  await sagaOrchestrator.run(registerOrganizationSaga, undo, context)

  if (context.session === undefined) {
    throw new Error("registration finished without a session")
  }
  return context.session
}
