import { randomUUID } from "node:crypto"
import { expect, type APIRequestContext } from "@playwright/test"
import type {
  CommentResponse,
  IncidentResponse,
  IncidentStatus,
  Severity,
  ServiceResponse,
  UserResponse,
} from "@workspace/shared"

import { API_URL, WEB_URL } from "./urls"

// The accounts and the service `db:seed` creates.
export const PEOPLE = {
  owner: { email: "owner@acme.com", name: "Alice Owner" },
  admin: { email: "admin@acme.com", name: "Bob Admin" },
  engineer: { email: "engineer@acme.com", name: "Carol Engineer" },
  viewer: { email: "viewer@acme.com", name: "Dave Viewer" },
} as const
export type Role = keyof typeof PEOPLE
export const PASSWORD = "password123"
export const SERVICE = "Payments API"

// A word no other test's data contains.
export const unique = (): string => `t${randomUUID().slice(0, 8)}`

// The API checks the Origin of a write, so these claim to be the web app.
const headers = { Origin: WEB_URL }

export async function signIn(
  request: APIRequestContext,
  role: Role
): Promise<void> {
  const response = await request.post(`${API_URL}/auth/login`, {
    headers,
    data: { email: PEOPLE[role].email, password: PASSWORD },
  })
  expect(response.status(), await response.text()).toBe(200)
}

/** Acting through the REST API: to set a scene, or as someone else. */
export class Api {
  constructor(private readonly request: APIRequestContext) {}

  async createIncident({
    title,
    severity = "HIGH",
    assignees = [],
  }: {
    title: string
    severity?: Severity
    assignees?: Role[]
  }): Promise<IncidentResponse> {
    const services = await this.send<ServiceResponse[]>("GET", "/services")
    const service = services.find(({ name }) => name === SERVICE)
    return this.send("POST", "/incidents", {
      title,
      severity,
      serviceId: service?.id,
      assignees: await Promise.all(
        assignees.map((role) => this.memberId(role))
      ),
    })
  }

  incident(id: string): Promise<IncidentResponse> {
    return this.send("GET", `/incidents/${id}`)
  }

  search(q: string): Promise<IncidentResponse[]> {
    return this.send("GET", `/incidents?q=${encodeURIComponent(q)}`)
  }

  /** Changes an incident at whatever version it is now at. */
  async update(
    id: string,
    change: { title?: string; status?: IncidentStatus; severity?: Severity }
  ): Promise<IncidentResponse> {
    const { version } = await this.incident(id)
    return this.send("PATCH", `/incidents/${id}`, { ...change, version })
  }

  resolve(id: string): Promise<IncidentResponse> {
    return this.send("POST", `/incidents/${id}/resolve`)
  }

  async assign(incidentId: string, role: Role): Promise<IncidentResponse> {
    return this.send("POST", `/incidents/${incidentId}/assignments`, {
      memberId: await this.memberId(role),
    })
  }

  async unassign(incidentId: string, role: Role): Promise<IncidentResponse> {
    const memberId = await this.memberId(role)
    return this.send(
      "DELETE",
      `/incidents/${incidentId}/assignments/${memberId}`
    )
  }

  comments(incidentId: string): Promise<CommentResponse[]> {
    return this.send("GET", `/incidents/${incidentId}/comments`)
  }

  comment(incidentId: string, content: string): Promise<CommentResponse> {
    return this.send("POST", `/incidents/${incidentId}/comments`, { content })
  }

  editComment(
    { incidentId, id }: CommentResponse,
    content: string
  ): Promise<CommentResponse> {
    return this.send("PATCH", `/incidents/${incidentId}/comments/${id}`, {
      content,
    })
  }

  deleteComment({ incidentId, id }: CommentResponse): Promise<void> {
    return this.send("DELETE", `/incidents/${incidentId}/comments/${id}`)
  }

  async memberId(role: Role): Promise<string> {
    const members = await this.send<UserResponse[]>("GET", "/members")
    const member = members.find(({ email }) => email === PEOPLE[role].email)
    expect(member, `no seeded ${role}`).toBeDefined()
    return member?.id ?? ""
  }

  private async send<T>(
    method: string,
    path: string,
    data?: unknown
  ): Promise<T> {
    const response = await this.request.fetch(`${API_URL}${path}`, {
      method,
      headers,
      data,
    })
    expect(
      response.ok(),
      `${method} ${path}: ${response.status()} ${await response.text()}`
    ).toBe(true)
    // A deletion answers with no body.
    if (response.status() === 204) return undefined as T
    const body = (await response.json()) as { data: T }
    return body.data
  }
}
