import { describe, expect, it } from "vitest"
import { expectedDatabase } from "../support/prisma-schema.js"

// The schema reader behind the schema-drift check. It must get the constructs
// the schema uses right, and refuse the ones it does not know: a check that
// skips what it cannot read would pass for the wrong reason.

const header = `
generator client {
  provider = "prisma-client"
}

datasource db {
  provider = "postgresql"
}
`

describe("the schema reader", () => {
  it("works out tables, columns, keys, indexes and foreign keys", () => {
    const database = expectedDatabase(`${header}
// A comment, and a trailing one below.
enum Color {
  RED
  BLUE // not the default
}

model Owner {
  id     String  @id @default(uuid())
  email  String  @unique
  paints Paint[]
}

model Paint {
  id        String   @id @default(uuid())
  ownerId   String
  color     Color    @default(RED)
  shade     Int      @default(3)
  note      String?
  data      Json
  blob      Bytes?
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  owner Owner @relation(fields: [ownerId], references: [id], onDelete: Cascade)

  @@unique([ownerId, color])
  @@index([ownerId, createdAt(sort: Desc), id])
}

model Link {
  a String
  b String

  @@id([a, b])
  @@index([b])
}
`)

    expect(database).toEqual({
      enums: { Color: ["BLUE", "RED"] },
      columns: {
        Owner: ["email text NOT NULL", "id text NOT NULL"],
        Paint: [
          "blob bytea NULL",
          `color "Color" NOT NULL DEFAULT 'RED'::"Color"`,
          "createdAt timestamp(3) without time zone NOT NULL DEFAULT CURRENT_TIMESTAMP",
          "data jsonb NOT NULL",
          "id text NOT NULL",
          "note text NULL",
          "ownerId text NOT NULL",
          "shade integer NOT NULL DEFAULT 3",
          "updatedAt timestamp(3) without time zone NOT NULL",
        ],
        Link: ["a text NOT NULL", "b text NOT NULL"],
      },
      indexes: {
        Owner: [
          "Owner_email_key UNIQUE (email)",
          "Owner_pkey PRIMARY KEY (id)",
        ],
        Paint: [
          "Paint_ownerId_color_key UNIQUE (ownerId, color)",
          "Paint_ownerId_createdAt_id_idx (ownerId, createdAt DESC, id)",
          "Paint_pkey PRIMARY KEY (id)",
        ],
        Link: ["Link_b_idx (b)", "Link_pkey PRIMARY KEY (a, b)"],
      },
      foreignKeys: {
        Paint: [
          "Paint_ownerId_fkey (ownerId) -> Owner (id) ON DELETE CASCADE ON UPDATE CASCADE",
        ],
      },
    })
  })

  it("applies Prisma's referential action defaults and reads the ones it is given", () => {
    const database = expectedDatabase(`${header}
model Mother {
  id       String  @id
  children Child[]
}

model Father {
  id       String  @id
  children Child[]
}

model Guardian {
  id       String  @id
  children Child[]
}

model Child {
  id         String  @id
  motherId   String
  fatherId   String?
  guardianId String

  mother   Mother   @relation(fields: [motherId], references: [id])
  father   Father?  @relation(fields: [fatherId], references: [id])
  guardian Guardian @relation(fields: [guardianId], references: [id], onDelete: NoAction, onUpdate: Restrict)
}
`)

    expect(database.foreignKeys["Child"]).toEqual([
      // Optional: the child survives its father, so the key is cleared.
      "Child_fatherId_fkey (fatherId) -> Father (id) ON DELETE SET NULL ON UPDATE CASCADE",
      "Child_guardianId_fkey (guardianId) -> Guardian (id) ON DELETE NO ACTION ON UPDATE RESTRICT",
      // Required, and no action named: the delete is refused.
      "Child_motherId_fkey (motherId) -> Mother (id) ON DELETE RESTRICT ON UPDATE CASCADE",
    ])
  })

  const model = (body: string, attributes = ""): string =>
    `${header}\nmodel Thing {\n  id String @id\n  ${body}\n  ${attributes}\n}\n`

  it.each([
    [
      "a type it does not know",
      model("weight Float"),
      /Unsupported type Float/,
    ],
    ["a list column", model("tags String[]"), /Unsupported list field/],
    [
      "a column renamed with @map",
      model(`name String @map("title")`),
      /Unsupported attribute @map on Thing\.name/,
    ],
    [
      "a native type",
      model("name String @db.VarChar(10)"),
      /Unsupported attribute @db/,
    ],
    [
      "a default it cannot reproduce",
      model("n Int @default(autoincrement())"),
      /Unsupported default autoincrement\(\)/,
    ],
    [
      "a string default",
      model(`name String @default("x")`),
      /Unsupported default "x"/,
    ],
    [
      "a table renamed with @@map",
      model("", `@@map("things")`),
      /Unsupported attribute Thing @@map/,
    ],
    [
      "an index with a name of its own",
      model("a String", `@@index([a], map: "mine")`),
      /Unsupported arguments of Thing @@index/,
    ],
    [
      "an index column option",
      model("a String", "@@index([a(length: 10)])"),
      /Unsupported index option/,
    ],
    [
      "an index name Postgres would cut short",
      model(
        "averyveryveryverylongcolumnname String\n  anotherveryverylongcolumnname String",
        "@@index([averyveryveryverylongcolumnname, anotherveryverylongcolumnname])"
      ),
      /too long for Postgres/,
    ],
    [
      "a second primary key",
      model("a String", "@@id([a])"),
      /more than one primary key/,
    ],
    [
      "a relation action it does not know",
      `${header}
model Other {
  id String @id
  things Thing[]
}
model Thing {
  id      String @id
  otherId String
  other   Other  @relation(fields: [otherId], references: [id], onDelete: Maybe)
}
`,
      /Unsupported referential action Maybe/,
    ],
    [
      "an enum value renamed with @map",
      `${header}\nenum Kind {\n  A @map("a")\n}\nmodel Thing {\n  id String @id\n}\n`,
      /Unsupported enum value in Kind/,
    ],
  ])("refuses %s", (_what, schema, message) => {
    expect(() => expectedDatabase(schema)).toThrow(message)
  })

  it("refuses a model without a primary key", () => {
    expect(() =>
      expectedDatabase(`${header}\nmodel Thing {\n  a String\n}\n`)
    ).toThrow(/Thing has no primary key/)
  })
})
