import { z } from "zod"

export type EnvSource = Record<string, string | undefined>

// Externalized configuration: every deployable reads its settings from the
// environment, validates them once at startup, and crashes fast on a bad value
// instead of failing later at runtime.
//
// This is the only place that touches process.env; callers export the parsed
// result and never read process.env again.
export function loadConfig<S extends z.ZodType>(
  schema: S,
  source: EnvSource = process.env,
  onInvalid: (message: string) => never = exitWithMessage
): z.output<S> {
  const parsed = schema.safeParse(source)
  if (!parsed.success) {
    return onInvalid(`Invalid environment:\n${z.prettifyError(parsed.error)}`)
  }
  return parsed.data
}

function exitWithMessage(message: string): never {
  console.error(message)
  process.exit(1)
}

// "a,b" -> ["a", "b"]; empty and missing values give an empty list.
export const commaSeparatedList = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  )
