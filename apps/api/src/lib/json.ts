import type { Prisma } from "@workspace/db"
import { z } from "zod"

const jsonObject = z.record(z.string(), z.json())

// Checks that a value survives JSON storage and hands it to Prisma as the JSON
// type it expects. Throws (a bug, not a user error) for a value that does not,
// such as a Date, a function or an undefined hidden inside an object.
export function toJsonObject(value: unknown): Prisma.InputJsonObject {
  return jsonObject.parse(value)
}
