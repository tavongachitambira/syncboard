import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { z } from "zod"
import {
  columnLine,
  expectedDatabase,
  foreignKeyLine,
  indexLine,
  postgresAction,
  type ExpectedDatabase,
} from "../support/prisma-schema.js"
import { componentTestsEnabled, db } from "./support/world.js"

// The migrations are hand-written SQL; the schema is what the code is written
// against. This reads the Postgres catalog of the migrated test database and
// compares it with what packages/db/prisma/schema.prisma declares: tables,
// columns with their types, nullability and defaults, enums, primary keys,
// unique constraints, indexes (with sort order) and foreign keys (with their
// delete rules), in both directions, so a column, index or table missing from
// either side is a failure. It is the offline stand-in for
// `prisma migrate diff --exit-code`.
const SCHEMA = resolve(
  import.meta.dirname,
  "../../../../packages/db/prisma/schema.prisma"
)

// Present only where Prisma's own `migrate deploy` ran.
const MIGRATIONS_TABLE = "_prisma_migrations"

const columnRows = z.array(
  z.object({
    table: z.string(),
    name: z.string(),
    type: z.string(),
    required: z.boolean(),
    default: z.string().nullable(),
  })
)

const indexRows = z.array(
  z.object({
    table: z.string(),
    name: z.string(),
    primary: z.boolean(),
    unique: z.boolean(),
    // Partial or on an expression: not something the schema can declare.
    special: z.boolean(),
    columns: z.array(z.string()),
  })
)

const foreignKeyRows = z.array(
  z.object({
    table: z.string(),
    name: z.string(),
    columns: z.array(z.string()),
    references: z.string(),
    referenced: z.array(z.string()),
    onDelete: z.string(),
    onUpdate: z.string(),
  })
)

const enumRows = z.array(
  z.object({ name: z.string(), values: z.array(z.string()) })
)

function grouped<Row extends { table: string }>(
  rows: Row[],
  line: (row: Row) => string
): Record<string, string[]> {
  const tables: Record<string, string[]> = {}
  for (const row of rows) {
    const lines = tables[row.table] ?? []
    lines.push(line(row))
    tables[row.table] = lines
  }
  for (const lines of Object.values(tables)) lines.sort()
  return tables
}

async function actualDatabase(): Promise<ExpectedDatabase> {
  const columns = columnRows.parse(
    await db().$queryRaw`
    SELECT c.relname::text AS "table", a.attname::text AS "name",
           format_type(a.atttypid, a.atttypmod) AS "type",
           a.attnotnull AS "required",
           pg_get_expr(d.adbin, d.adrelid) AS "default"
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE n.nspname = current_schema() AND c.relkind = 'r'
      AND c.relname <> ${MIGRATIONS_TABLE}
      AND a.attnum > 0 AND NOT a.attisdropped
  `
  )

  const indexes = indexRows.parse(
    await db().$queryRaw`
    SELECT t.relname::text AS "table", i.relname::text AS "name",
           ix.indisprimary AS "primary", ix.indisunique AS "unique",
           (ix.indpred IS NOT NULL OR ix.indexprs IS NOT NULL) AS "special",
           (SELECT array_agg(
                     a.attname::text
                     || CASE WHEN (ix.indoption[(k.ord - 1)::int] & 1) = 1
                             THEN ' DESC' ELSE '' END
                     ORDER BY k.ord)
              FROM unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a
                ON a.attrelid = ix.indrelid AND a.attnum = k.attnum
           ) AS "columns"
    FROM pg_index ix
    JOIN pg_class t ON t.oid = ix.indrelid
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = current_schema() AND t.relkind = 'r'
      AND t.relname <> ${MIGRATIONS_TABLE}
  `
  )

  const foreignKeys = foreignKeyRows.parse(
    await db().$queryRaw`
    SELECT t.relname::text AS "table", c.conname::text AS "name",
           (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a
                ON a.attrelid = c.conrelid AND a.attnum = k.attnum
           ) AS "columns",
           rt.relname::text AS "references",
           (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a
                ON a.attrelid = c.confrelid AND a.attnum = k.attnum
           ) AS "referenced",
           c.confdeltype::text AS "onDelete", c.confupdtype::text AS "onUpdate"
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_class rt ON rt.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE c.contype = 'f' AND n.nspname = current_schema()
      AND t.relname <> ${MIGRATIONS_TABLE}
  `
  )

  const enums = enumRows.parse(
    await db().$queryRaw`
    SELECT t.typname::text AS "name", array_agg(e.enumlabel::text) AS "values"
    FROM pg_type t
    JOIN pg_enum e ON e.enumtypid = t.oid
    JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = current_schema()
    GROUP BY t.typname
  `
  )

  return {
    enums: Object.fromEntries(
      enums.map((item) => [item.name, [...item.values].sort()])
    ),
    columns: grouped(columns, (column) =>
      columnLine({
        name: column.name,
        type: column.type,
        required: column.required,
        defaultValue: column.default,
      })
    ),
    indexes: grouped(indexes, (index) =>
      indexLine({
        name: index.name,
        kind: index.primary ? "PRIMARY KEY" : index.unique ? "UNIQUE" : null,
        columns: index.special
          ? [...index.columns, "<partial or expression>"]
          : index.columns,
      })
    ),
    foreignKeys: grouped(foreignKeys, (key) =>
      foreignKeyLine({
        name: key.name,
        columns: key.columns,
        references: key.references,
        referenced: key.referenced,
        onDelete: postgresAction(key.onDelete),
        onUpdate: postgresAction(key.onUpdate),
      })
    ),
  }
}

describe.skipIf(!componentTestsEnabled)(
  "the migrated database against schema.prisma",
  () => {
    const expected = () => expectedDatabase(readFileSync(SCHEMA, "utf8"))
    let actual: Promise<ExpectedDatabase> | undefined
    const current = () => (actual ??= actualDatabase())

    it("has the tables and columns the schema declares, with their types, nullability and defaults", async () => {
      // Guards against both sides being empty, which would agree.
      expect(Object.keys(expected().columns)).not.toHaveLength(0)
      expect((await current()).columns).toEqual(expected().columns)
    })

    it("has the primary keys, unique constraints and indexes the schema declares, and no others", async () => {
      expect((await current()).indexes).toEqual(expected().indexes)
    })

    it("has the foreign keys the schema declares, with their delete rules", async () => {
      expect((await current()).foreignKeys).toEqual(expected().foreignKeys)
    })

    it("has the enum types the schema declares, with their values", async () => {
      expect((await current()).enums).toEqual(expected().enums)
    })
  }
)
