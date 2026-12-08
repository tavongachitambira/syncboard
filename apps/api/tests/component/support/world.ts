import { randomUUID } from "node:crypto"
import bcrypt from "bcryptjs"
import { Redis } from "ioredis"
import { createPrismaClient, type PrismaClient } from "@workspace/db"
import { afterAll, expect, inject } from "vitest"
import { z } from "zod"
import { Client, type ApiResponse } from "./client.js"

export const stack = inject("stack")
export const componentTestsEnabled = stack !== null

export const API = "/api/v1"
export const PASSWORD = "correct horse battery"

export function requireStack() {
  if (stack === null) throw new Error("The component stack is not running")
  return stack
}

// Straight to the database, for what the API has no endpoint for (accepting an
// invitation) and for checking what the pipeline wrote.
let database: PrismaClient | undefined
export function db(): PrismaClient {
  database ??= createPrismaClient(requireStack().databaseUrl, {
    maxConnections: 2,
  })
  return database
}
afterAll(async () => {
  await database?.$disconnect()
  database = undefined
})

// The Redis the services use, to look at what they keep there (cached values,
// refresh tokens, stream entries).
let cache: Redis | undefined
export function redis(): Redis {
  cache ??= new Redis(requireStack().redisUrl, { maxRetriesPerRequest: 2 })
  return cache
}
afterAll(async () => {
  await cache?.quit()
  cache = undefined
})

export const newClient = (): Client => new Client(requireStack().apiUrl)

export const apiUrl = (): string => requireStack().apiUrl

// What operators present to /metrics and /internal/*.
export const internalHeaders = (): Record<string, string> => ({
  "x-internal-token": requireStack().internalToken,
})

export type Member = {
  id: string
  email: string
  client: Client
}

export type Tenant = {
  organizationId: string
  owner: Member
}

const sessionShape = z.object({
  data: z.object({
    user: z.object({ id: z.string(), organizationId: z.string() }),
  }),
})

// A new organization with its owner, through the real registration saga.
export async function registerTenant(label = "tenant"): Promise<Tenant> {
  const unique = randomUUID().slice(0, 8)
  const email = `${label}-${unique}@example.test`
  const client = newClient()

  const response = await client.post(`${API}/auth/register`, {
    email,
    password: PASSWORD,
    displayName: `Owner ${unique}`,
    organizationName: `${label} ${unique}`,
  })
  expect(response.status, response.text).toBe(201)

  const { user } = sessionShape.parse(response.body).data
  return {
    organizationId: user.organizationId,
    owner: { id: user.id, email, client },
  }
}

// A second (or third) member of an organization, logged in. Invitations cannot
// be accepted through the API yet, so the row is created directly.
export async function addMember(
  tenant: Tenant,
  role: "ADMIN" | "ENGINEER" | "VIEWER" = "ENGINEER",
  displayName = `${role.toLowerCase()} ${randomUUID().slice(0, 6)}`
): Promise<Member> {
  const email = `${role.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`
  const created = await db().user.create({
    data: {
      organizationId: tenant.organizationId,
      email,
      passwordHash: await bcrypt.hash(PASSWORD, 4),
      displayName,
      role,
    },
    select: { id: true },
  })

  const client = newClient()
  const response = await client.post(`${API}/auth/login`, {
    email,
    password: PASSWORD,
  })
  expect(response.status, response.text).toBe(200)
  return { id: created.id, email, client }
}

const idShape = z.object({ data: z.object({ id: z.string() }) })
export const idOf = (response: ApiResponse): string =>
  idShape.parse(response.body).data.id

const listShape = z.object({ data: z.array(z.unknown()) })
export const listOf = (response: ApiResponse): unknown[] =>
  listShape.parse(response.body).data

// What the pipeline needs time for: the outbox relay, the stream, a consumer.
// Retries the assertions until they hold or the time is up.
export async function eventually(
  assertion: () => void | Promise<void>,
  timeoutMs = 10_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      await assertion()
      return
    } catch (error) {
      if (Date.now() > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

export async function createService(
  owner: Member,
  name = `service-${randomUUID().slice(0, 6)}`
): Promise<string> {
  const response = await owner.client.post(`${API}/services`, { name })
  expect(response.status, response.text).toBe(201)
  return idOf(response)
}

export async function createIncident(
  member: Member,
  serviceId: string,
  overrides: Record<string, unknown> = {}
): Promise<string> {
  const response = await member.client.post(`${API}/incidents`, {
    title: "Checkout returns 500",
    severity: "HIGH",
    serviceId,
    ...overrides,
  })
  expect(response.status, response.text).toBe(201)
  return idOf(response)
}
