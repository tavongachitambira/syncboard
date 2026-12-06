// What the database should look like for a Prisma schema, worked out from the
// schema text alone. `prisma migrate diff` does the same job with Prisma's
// schema engine, a binary that not every environment can download. This reads
// only the constructs the schema uses today and throws on any it does not
// know, so the check can go stale loudly but never silently.

export type ExpectedDatabase = {
  // Enum name -> its values, sorted (Prisma does not keep their order).
  enums: Record<string, string[]>
  // Table -> one line per column.
  columns: Record<string, string[]>
  // Table -> one line per primary key, unique constraint and index.
  indexes: Record<string, string[]>
  // Table -> one line per foreign key.
  foreignKeys: Record<string, string[]>
}

// The lines compared. The database side builds them with the same functions,
// from the Postgres catalog, so both sides read the same.

export function columnLine(column: {
  name: string
  type: string
  required: boolean
  defaultValue: string | null
}): string {
  const line = `${column.name} ${column.type} ${column.required ? "NOT NULL" : "NULL"}`
  return column.defaultValue === null
    ? line
    : `${line} DEFAULT ${column.defaultValue}`
}

export function indexLine(index: {
  name: string
  kind: "PRIMARY KEY" | "UNIQUE" | null
  columns: string[]
}): string {
  const columns = `(${index.columns.join(", ")})`
  return index.kind === null
    ? `${index.name} ${columns}`
    : `${index.name} ${index.kind} ${columns}`
}

export function foreignKeyLine(key: {
  name: string
  columns: string[]
  references: string
  referenced: string[]
  onDelete: string
  onUpdate: string
}): string {
  return (
    `${key.name} (${key.columns.join(", ")}) -> ` +
    `${key.references} (${key.referenced.join(", ")}) ` +
    `ON DELETE ${key.onDelete} ON UPDATE ${key.onUpdate}`
  )
}

// The one-letter codes of pg_constraint.confdeltype / confupdtype.
const POSTGRES_ACTIONS: Record<string, string> = {
  a: "NO ACTION",
  r: "RESTRICT",
  c: "CASCADE",
  n: "SET NULL",
  d: "SET DEFAULT",
}

export function postgresAction(code: string): string {
  return POSTGRES_ACTIONS[code] ?? `unknown action ${code}`
}

const SCALAR_TYPES: Record<string, string> = {
  String: "text",
  Int: "integer",
  DateTime: "timestamp(3) without time zone",
  Json: "jsonb",
  Bytes: "bytea",
}

const PRISMA_ACTIONS: Record<string, string> = {
  Cascade: "CASCADE",
  NoAction: "NO ACTION",
  Restrict: "RESTRICT",
  SetNull: "SET NULL",
  SetDefault: "SET DEFAULT",
}

const FIELD_ATTRIBUTES = new Set([
  "id",
  "unique",
  "default",
  "updatedAt",
  "relation",
])
const BLOCK_ATTRIBUTES = new Set(["id", "unique", "index"])
const RELATION_ARGUMENTS = new Set([
  "fields",
  "references",
  "onDelete",
  "onUpdate",
])

// The longest name Postgres keeps. Prisma shortens longer ones its own way.
const MAX_NAME_LENGTH = 63

type Attribute = { name: string; args: string }

type Field = {
  name: string
  type: string
  list: boolean
  optional: boolean
  attributes: Attribute[]
}

type Model = { name: string; fields: Field[]; attributes: Attribute[] }

type Arguments = { positional: string[]; named: Map<string, string> }

// An identifier the way Postgres prints it: quoted unless plain lower case.
function printed(name: string): string {
  return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name}"`
}

// "@default(uuid())" -> { name: "default", args: "uuid()" }. Handles one level
// of parentheses inside the arguments.
function attributesIn(text: string): Attribute[] {
  return [...text.matchAll(/@@?(\w+)(?:\(((?:[^()]|\([^()]*\))*)\))?/g)].map(
    (match) => ({ name: match[1] ?? "", args: match[2] ?? "" })
  )
}

// Splits at the commas that are not inside () or [].
function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let part = ""
  for (const char of text) {
    if (char === "(" || char === "[") depth += 1
    if (char === ")" || char === "]") depth -= 1
    if (char === "," && depth === 0) {
      parts.push(part.trim())
      part = ""
    } else {
      part += char
    }
  }
  if (part.trim() !== "") parts.push(part.trim())
  return parts
}

function argumentsOf(args: string): Arguments {
  const positional: string[] = []
  const named = new Map<string, string>()
  for (const part of splitTopLevel(args)) {
    const keyed = /^(\w+):\s*(.*)$/s.exec(part)
    if (keyed?.[1] !== undefined && keyed[2] !== undefined) {
      named.set(keyed[1], keyed[2])
    } else {
      positional.push(part)
    }
  }
  return { positional, named }
}

function listOf(text: string | undefined, where: string): string[] {
  const inner = /^\[(.*)\]$/s.exec((text ?? "").trim())?.[1]
  if (inner === undefined) throw new Error(`Expected a list on ${where}`)
  return splitTopLevel(inner)
}

type IndexedColumn = { name: string; descending: boolean }

// "[a, b(sort: Desc)]" -> a ascending, b descending.
function indexedColumns(text: string, where: string): IndexedColumn[] {
  return listOf(text, where).map((item) => {
    const match = /^(\w+)(?:\(([^)]*)\))?$/.exec(item)
    const name = match?.[1]
    if (name === undefined) {
      throw new Error(`Unsupported index column ${item} on ${where}`)
    }
    const options = match?.[2]
    if (options === undefined) return { name, descending: false }
    if (/^sort:\s*Desc$/.test(options)) return { name, descending: true }
    if (/^sort:\s*Asc$/.test(options)) return { name, descending: false }
    throw new Error(`Unsupported index option ${item} on ${where}`)
  })
}

function blocksOf(
  lines: string[],
  keyword: "model" | "enum"
): Map<string, string[]> {
  const blocks = new Map<string, string[]>()
  const opening = new RegExp(`^${keyword}\\s+(\\w+)\\s*\\{$`)
  let open: string[] | undefined
  for (const line of lines) {
    const name = opening.exec(line)?.[1]
    if (name !== undefined) {
      open = []
      blocks.set(name, open)
    } else if (line === "}") {
      open = undefined
    } else if (open !== undefined) {
      open.push(line)
    }
  }
  return blocks
}

function parseModel(name: string, body: string[]): Model {
  const fields: Field[] = []
  const attributes: Attribute[] = []
  for (const line of body) {
    if (line.startsWith("@@")) {
      attributes.push(...attributesIn(line))
      continue
    }
    const [, fieldName, type, marker, rest] =
      /^(\w+)\s+(\w+)(\[\]|\?)?(?:\s+(.*))?$/.exec(line) ?? []
    if (fieldName === undefined || type === undefined) {
      throw new Error(`Cannot read ${name}: ${line}`)
    }
    fields.push({
      name: fieldName,
      type,
      list: marker === "[]",
      optional: marker === "?",
      attributes: attributesIn(rest ?? ""),
    })
  }
  return { name, fields, attributes }
}

function enumValue(enumName: string, line: string): string {
  if (!/^\w+$/.test(line)) {
    throw new Error(`Unsupported enum value in ${enumName}: ${line}`)
  }
  return line
}

function action(value: string, where: string): string {
  const sql = PRISMA_ACTIONS[value]
  if (sql === undefined) {
    throw new Error(`Unsupported referential action ${value} on ${where}`)
  }
  return sql
}

function nameOf(
  table: string,
  columns: string[],
  suffix: "key" | "idx" | "fkey"
): string {
  const name = `${table}_${columns.join("_")}_${suffix}`
  if (name.length > MAX_NAME_LENGTH) {
    throw new Error(
      `${name} is too long for Postgres; Prisma would shorten it in a way this check does not model`
    )
  }
  return name
}

function defaultOf(
  field: Field,
  enumeration: string[] | undefined,
  where: string
): string | null {
  const attribute = field.attributes.find((item) => item.name === "default")
  if (attribute === undefined) return null
  const value = attribute.args.trim()
  // Prisma makes these itself; the database has no default.
  if (value === "uuid()") return null
  if (value === "now()" && field.type === "DateTime") return "CURRENT_TIMESTAMP"
  if (field.type === "Int" && /^-?\d+$/.test(value)) return value
  if (enumeration?.includes(value) === true) {
    return `'${value}'::${printed(field.type)}`
  }
  throw new Error(`Unsupported default ${value} on ${where}`)
}

// The foreign key a relation field stands for, or undefined for the other side
// of a relation, which has no column of its own.
function foreignKeyOf(
  table: string,
  field: Field,
  target: Model
): string | undefined {
  const where = `${table}.${field.name}`
  const relation = field.attributes.find((item) => item.name === "relation")
  const { positional, named } = argumentsOf(relation?.args ?? "")
  if (positional.length > 0) {
    throw new Error(`Unsupported arguments of @relation on ${where}`)
  }
  for (const key of named.keys()) {
    if (!RELATION_ARGUMENTS.has(key)) {
      throw new Error(`Unsupported @relation argument ${key} on ${where}`)
    }
  }
  const fields = named.get("fields")
  if (fields === undefined) return undefined

  const columns = listOf(fields, where)
  return foreignKeyLine({
    name: nameOf(table, columns, "fkey"),
    columns,
    references: target.name,
    referenced: listOf(named.get("references"), where),
    onDelete: action(
      named.get("onDelete") ?? (field.optional ? "SetNull" : "Restrict"),
      where
    ),
    onUpdate: action(named.get("onUpdate") ?? "Cascade", where),
  })
}

function describeModel(
  model: Model,
  models: Map<string, Model>,
  enums: Map<string, string[]>
): { columns: string[]; indexes: string[]; foreignKeys: string[] } {
  const table = model.name
  const columns: string[] = []
  const indexes: string[] = []
  const foreignKeys: string[] = []
  let primaryKey: string[] | undefined

  for (const field of model.fields) {
    const where = `${table}.${field.name}`
    for (const { name, args } of field.attributes) {
      if (!FIELD_ATTRIBUTES.has(name)) {
        throw new Error(`Unsupported attribute @${name} on ${where}`)
      }
      if (name !== "default" && name !== "relation" && args !== "") {
        throw new Error(`Unsupported arguments of @${name} on ${where}`)
      }
    }
    const has = (name: string): boolean =>
      field.attributes.some((item) => item.name === name)

    const target = models.get(field.type)
    if (target !== undefined) {
      const foreignKey = foreignKeyOf(table, field, target)
      if (foreignKey !== undefined) foreignKeys.push(foreignKey)
      continue
    }

    if (field.list) throw new Error(`Unsupported list field ${where}`)
    const enumeration = enums.get(field.type)
    const type =
      SCALAR_TYPES[field.type] ??
      (enumeration === undefined ? undefined : printed(field.type))
    if (type === undefined) {
      throw new Error(`Unsupported type ${field.type} on ${where}`)
    }
    columns.push(
      columnLine({
        name: field.name,
        type,
        required: !field.optional,
        defaultValue: defaultOf(field, enumeration, where),
      })
    )
    if (has("id")) {
      if (primaryKey !== undefined) {
        throw new Error(`${table} has more than one primary key`)
      }
      primaryKey = [field.name]
    }
    if (has("unique")) {
      indexes.push(
        indexLine({
          name: nameOf(table, [field.name], "key"),
          kind: "UNIQUE",
          columns: [field.name],
        })
      )
    }
  }

  for (const attribute of model.attributes) {
    const where = `${table} @@${attribute.name}`
    if (!BLOCK_ATTRIBUTES.has(attribute.name)) {
      throw new Error(`Unsupported attribute ${where}`)
    }
    const { positional, named } = argumentsOf(attribute.args)
    const [list] = positional
    if (list === undefined || positional.length !== 1 || named.size > 0) {
      throw new Error(`Unsupported arguments of ${where}: ${attribute.args}`)
    }
    const members = indexedColumns(list, where)
    const names = members.map((member) => member.name)
    const withOrder = members.map((member) =>
      member.descending ? `${member.name} DESC` : member.name
    )

    if (attribute.name === "id") {
      if (primaryKey !== undefined) {
        throw new Error(`${table} has more than one primary key`)
      }
      if (members.some((member) => member.descending)) {
        throw new Error(`Unsupported sort order in ${where}`)
      }
      primaryKey = names
    } else if (attribute.name === "unique") {
      indexes.push(
        indexLine({
          name: nameOf(table, names, "key"),
          kind: "UNIQUE",
          columns: withOrder,
        })
      )
    } else {
      indexes.push(
        indexLine({
          name: nameOf(table, names, "idx"),
          kind: null,
          columns: withOrder,
        })
      )
    }
  }

  if (primaryKey === undefined) throw new Error(`${table} has no primary key`)
  indexes.push(
    indexLine({
      name: `${table}_pkey`,
      kind: "PRIMARY KEY",
      columns: primaryKey,
    })
  )

  return {
    columns: columns.sort(),
    indexes: indexes.sort(),
    foreignKeys: foreignKeys.sort(),
  }
}

export function expectedDatabase(schema: string): ExpectedDatabase {
  const lines = schema
    .split("\n")
    .map((line) => line.replace(/\/\/.*$/, "").trim())
    .filter((line) => line !== "")

  const enums = new Map<string, string[]>()
  for (const [name, body] of blocksOf(lines, "enum")) {
    enums.set(
      name,
      body.map((line) => enumValue(name, line))
    )
  }
  const models = new Map<string, Model>()
  for (const [name, body] of blocksOf(lines, "model")) {
    models.set(name, parseModel(name, body))
  }

  const database: ExpectedDatabase = {
    enums: {},
    columns: {},
    indexes: {},
    foreignKeys: {},
  }
  for (const [name, values] of enums) database.enums[name] = [...values].sort()
  for (const model of models.values()) {
    const described = describeModel(model, models, enums)
    database.columns[model.name] = described.columns
    database.indexes[model.name] = described.indexes
    if (described.foreignKeys.length > 0) {
      database.foreignKeys[model.name] = described.foreignKeys
    }
  }
  return database
}
