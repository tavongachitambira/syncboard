/** Calendar maths for the date range picker. Local time, whole days, no dependencies. */

export type DateRange = { from: Date | null; to: Date | null }
export type DatePreset = { id: string; label: string; range: (today: Date) => DateRange }

export const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate())
export const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
export const startOfMonth = (date: Date) => new Date(date.getFullYear(), date.getMonth(), 1)
export const endOfMonth = (date: Date) => new Date(date.getFullYear(), date.getMonth() + 1, 0)
export const daysInMonth = (date: Date) => endOfMonth(date).getDate()

/** Keeps the day of month where it exists ("31 Jan" + 1 month = "28 Feb"). */
export function addMonths(date: Date, months: number) {
  const first = new Date(date.getFullYear(), date.getMonth() + months, 1)
  return new Date(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), daysInMonth(first)))
}

export const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/** Negative when a is before b, 0 when same day, positive after. Whole days, DST-safe. */
export function diffDays(a: Date, b: Date) {
  const utc = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
  return Math.round((utc(a) - utc(b)) / 86_400_000)
}
export const compareDays = diffDays

export function toISODate(date: Date) {
  const pad = (value: number, width = 2) => String(value).padStart(width, "0")
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function validDate(year: number, month: number, day: number): Date | null {
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : null
}

export function parseISODate(text: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim())
  return match ? validDate(Number(match[1]), Number(match[2]), Number(match[3])) : null
}

type DateOrder = "dmy" | "mdy" | "ymd"

/** The order a locale writes numeric dates in: "mdy" for en-US, "dmy" for en-GB. */
export function dateOrder(locale: string): DateOrder {
  const parts = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(2001, 10, 22))
  const order = parts
    .filter((part) => part.type === "day" || part.type === "month" || part.type === "year")
    .map((part) => part.type.charAt(0))
    .join("")
  return order === "dmy" || order === "mdy" || order === "ymd" ? order : "dmy"
}

/** "mm/dd/yyyy" for en-US: shown as the input's placeholder and in error messages. */
export function datePlaceholder(locale: string): string {
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(2001, 10, 22))
    .map((part) =>
      part.type === "day"
        ? "dd"
        : part.type === "month"
          ? "mm"
          : part.type === "year"
            ? "yyyy"
            : part.value
    )
    .join("")
}

/** Accepts 2026-11-29 and numeric dates in the locale's order (29/11/2026, 11-29-2026). */
export function parseDateInput(text: string, locale: string): Date | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const iso = parseISODate(trimmed)
  if (iso) return iso
  const match = /^(\d{1,4})[./\-\s](\d{1,2})[./\-\s](\d{1,4})$/.exec(trimmed)
  if (!match) return null
  const first = Number(match[1])
  const second = Number(match[2])
  const third = Number(match[3])
  const order = dateOrder(locale)
  let year: number
  let month: number
  let day: number
  if (order === "ymd" || (match[1] ?? "").length === 4) {
    year = first
    month = second
    day = third
  } else if (order === "mdy") {
    month = first
    day = second
    year = third
  } else {
    day = first
    month = second
    year = third
  }
  if (year < 100) year += 2000
  return validDate(year, month, day)
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekStartsOn(locale: string): number {
  try {
    const intlLocale = new Intl.Locale(locale) as unknown as {
      getWeekInfo?: () => { firstDay: number }
      weekInfo?: { firstDay: number }
    }
    const first = (intlLocale.getWeekInfo?.() ?? intlLocale.weekInfo)?.firstDay
    return typeof first === "number" ? first % 7 : 1
  } catch {
    return 1
  }
}

/** Always six rows so the picker does not change height from month to month. */
export function monthGrid(month: Date, weekStart: number): (Date | null)[][] {
  const first = startOfMonth(month)
  const lead = (first.getDay() - weekStart + 7) % 7
  const cells: (Date | null)[] = Array.from({ length: lead }, () => null)
  for (let day = 1; day <= daysInMonth(first); day++) {
    cells.push(new Date(first.getFullYear(), first.getMonth(), day))
  }
  while (cells.length < 42) cells.push(null)
  const weeks: (Date | null)[][] = []
  for (let i = 0; i < 42; i += 7) weeks.push(cells.slice(i, i + 7))
  return weeks
}

export const DEFAULT_PRESETS: readonly DatePreset[] = [
  { id: "today", label: "Today", range: (today) => ({ from: today, to: today }) },
  {
    id: "yesterday",
    label: "Yesterday",
    range: (today) => {
      const day = addDays(today, -1)
      return { from: day, to: day }
    },
  },
  { id: "7d", label: "Last 7 days", range: (today) => ({ from: addDays(today, -6), to: today }) },
  { id: "30d", label: "Last 30 days", range: (today) => ({ from: addDays(today, -29), to: today }) },
  { id: "90d", label: "Last 90 days", range: (today) => ({ from: addDays(today, -89), to: today }) },
  { id: "month", label: "This month", range: (today) => ({ from: startOfMonth(today), to: today }) },
  {
    id: "last-month",
    label: "Last month",
    range: (today) => {
      const first = addMonths(startOfMonth(today), -1)
      return { from: first, to: endOfMonth(first) }
    },
  },
]
