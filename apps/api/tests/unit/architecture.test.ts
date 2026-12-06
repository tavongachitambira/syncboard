import { describe, expect, it } from "vitest"
import {
  findCycles,
  importsUnder,
  type ImportEdge,
} from "../support/imports.js"

// Fitness functions: the structural rules the design depends on, checked
// against the source. They fail the build when a change quietly breaks one, for
// example a lib/ file reaching into a module, or one module reading another's
// tables through its internals.

const API = "apps/api/src"
const api = importsUnder(API)

type Rule = {
  name: string
  why: string
  // The imports that break the rule.
  violations: (edges: readonly ImportEdge[]) => ImportEdge[]
}

const inside = (edge: ImportEdge, directory: string): boolean =>
  edge.file.startsWith(`${directory}/`)
const targets = (edge: ImportEdge, directory: string): boolean =>
  edge.target?.startsWith(`${directory}/`) === true
const moduleOf = (path: string | null): string | undefined =>
  path?.match(/^apps\/api\/src\/modules\/([^/]+)\//)?.[1]

const apiRules: Rule[] = [
  {
    name: "lib/ does not depend on modules/",
    why: "lib is the shared base the modules stand on; a dependency back up makes a cycle waiting to happen.",
    violations: (edges) =>
      edges.filter(
        (edge) => inside(edge, `${API}/lib`) && targets(edge, `${API}/modules`)
      ),
  },
  {
    name: "a module reaches another module only through its public read files (*.queries, *.cached, *.bus)",
    why: "modules own their tables and rules; what they share is a read contract, not internals.",
    violations: (edges) =>
      edges.filter((edge) => {
        const from = moduleOf(edge.file)
        const to = moduleOf(edge.target)
        return (
          from !== undefined &&
          to !== undefined &&
          from !== to &&
          !/\.(queries|cached|bus)\.js$/.test(edge.specifier)
        )
      }),
  },
  {
    name: "a service does not call another service",
    why: "services are independent units of business logic; coordination goes through events or a command/composition layer.",
    violations: (edges) =>
      edges.filter(
        (edge) =>
          edge.file.endsWith(".service.ts") &&
          /\.service\.js$/.test(edge.specifier)
      ),
  },
  {
    name: "module routers do not touch the database",
    why: "a router translates HTTP; data access belongs to services, commands and queries. (The operator router in bootstrap/ is handed the client for outbox and saga maintenance and is not a business module.)",
    violations: (edges) =>
      edges.filter(
        (edge) =>
          inside(edge, `${API}/modules`) &&
          edge.file.endsWith(".router.ts") &&
          /(\/lib\/(prisma|database)|^@workspace\/db)/.test(edge.specifier)
      ),
  },
  {
    name: "visitors are pure: no I/O dependencies",
    why: "a visitor only maps an event to a result, so it can be tested without a database or broker.",
    violations: (edges) =>
      edges.filter(
        (edge) =>
          inside(edge, `${API}/visitors`) &&
          edge.specifier !== "@workspace/shared" &&
          !/^\.\/[\w.-]+\.js$/.test(edge.specifier) &&
          !/^\.\.\/modules\/[\w-]+\/[\w.-]+\.intent\.js$/.test(edge.specifier)
      ),
  },
  {
    name: "only the composition roots reach into consumers/, jobs/ and bootstrap/",
    why: "the event pipeline and workers are wired in one place; nothing else should depend on them.",
    violations: (edges) =>
      edges.filter(
        (edge) =>
          !/^apps\/api\/src\/(consumers|jobs|bootstrap)\//.test(edge.file) &&
          !/^apps\/api\/src\/(server|worker)\.ts$/.test(edge.file) &&
          [`${API}/consumers`, `${API}/jobs`, `${API}/bootstrap`].some(
            (directory) => targets(edge, directory)
          )
      ),
  },
  {
    name: "modules do not depend on the HTTP gateway or the pipeline entry points",
    why: "business modules must stay usable without HTTP concerns (back pressure, request context) wrapped around them.",
    violations: (edges) =>
      edges.filter(
        (edge) =>
          inside(edge, `${API}/modules`) &&
          [
            `${API}/gateway`,
            `${API}/consumers`,
            `${API}/jobs`,
            `${API}/bootstrap`,
          ].some((directory) => targets(edge, directory))
      ),
  },
]

describe("architecture: apps/api", () => {
  it("the scanner sees the code it is meant to check", () => {
    expect(api.length).toBeGreaterThan(300)
    expect(
      api.some(
        (edge) =>
          edge.file === `${API}/app.ts` &&
          edge.target === `${API}/modules/incidents/incidents.router.js`
      )
    ).toBe(true)
    expect(
      api.some(
        (edge) => edge.file.endsWith("dashboard.ts") && moduleOf(edge.target)
      )
    ).toBe(true)
  })

  it.each(apiRules.map((rule) => [rule.name, rule] as const))(
    "%s",
    (_name, rule) => {
      expect(
        rule
          .violations(api)
          .map((edge) => `${edge.file} imports ${edge.specifier}`),
        rule.why
      ).toEqual([])
    }
  )

  it("each rule would catch a violation (they are not vacuous)", () => {
    const synthetic: ImportEdge[] = [
      {
        file: `${API}/lib/x.ts`,
        specifier: "../modules/a/a.service.js",
        target: `${API}/modules/a/a.service.js`,
      },
      {
        file: `${API}/modules/a/a.service.ts`,
        specifier: "../b/b.service.js",
        target: `${API}/modules/b/b.service.js`,
      },
      {
        file: `${API}/modules/a/a.router.ts`,
        specifier: "../../lib/prisma.js",
        target: `${API}/lib/prisma.js`,
      },
      {
        file: `${API}/visitors/v.ts`,
        specifier: "../lib/prisma.js",
        target: `${API}/lib/prisma.js`,
      },
      {
        file: `${API}/modules/a/a.ts`,
        specifier: "../../jobs/j.js",
        target: `${API}/jobs/j.js`,
      },
    ]

    for (const rule of apiRules) {
      expect(rule.violations(synthetic).length, rule.name).toBeGreaterThan(0)
    }
  })

  it("has no import cycles", () => {
    expect(findCycles(api).map((cycle) => cycle.join(" -> "))).toEqual([])
  })
})

describe("architecture: workspace", () => {
  const APPS = ["api", "socket", "web", "docs"]

  // Does this import reach into an app other than `own` (any app, when own is
  // not given)?
  function reachesApp(edge: ImportEdge, own?: string): boolean {
    const named = APPS.find(
      (app) =>
        edge.specifier === `@workspace/${app}` ||
        edge.specifier.startsWith(`@workspace/${app}/`)
    )
    if (named !== undefined) return named !== own
    const directory = edge.target?.match(/^apps\/([^/]+)\//)?.[1]
    return directory !== undefined && directory !== own
  }

  const describeEdge = (edge: ImportEdge): string =>
    `${edge.file} imports ${edge.specifier}`

  it("apps do not import other apps", () => {
    const offenders = ["api", "socket"].flatMap((app) =>
      importsUnder(`apps/${app}/src`)
        .filter((edge) => reachesApp(edge, app))
        .map(describeEdge)
    )

    expect(offenders).toEqual([])
  })

  it("packages do not import apps", () => {
    const offenders = ["chassis", "db", "shared"].flatMap((name) =>
      importsUnder(`packages/${name}/src`)
        .filter((edge) => reachesApp(edge))
        .map(describeEdge)
    )

    expect(offenders).toEqual([])
  })

  it("the chassis depends on no other workspace package", () => {
    const chassis = importsUnder("packages/chassis/src")

    expect(chassis.length).toBeGreaterThan(50)
    expect(
      chassis
        .filter((edge) => edge.specifier.startsWith("@workspace/"))
        .map(describeEdge)
    ).toEqual([])
  })

  it("shared stays usable in the browser: it imports only relative files and zod", () => {
    const shared = importsUnder("packages/shared/src")

    expect(shared.length).toBeGreaterThan(20)
    expect(
      shared
        .filter((edge) => edge.target === null && edge.specifier !== "zod")
        .map(describeEdge)
    ).toEqual([])
  })

  it("the web app does not import the server apps or the server packages", () => {
    const serverOnly = ["@workspace/db", "@workspace/chassis"]
    const web = importsUnder("apps/web")

    expect(web.length).toBeGreaterThan(20)
    expect(
      web
        .filter(
          (edge) =>
            reachesApp(edge, "web") ||
            serverOnly.some((name) => edge.specifier.startsWith(name))
        )
        .map(describeEdge)
    ).toEqual([])
  })

  it("the rules above would catch a violation", () => {
    const edge = (specifier: string, target: string | null): ImportEdge => ({
      file: "x.ts",
      specifier,
      target,
    })

    expect(reachesApp(edge("@workspace/api", null), "web")).toBe(true)
    expect(
      reachesApp(edge("../../socket/src/x.js", "apps/socket/src/x.js"), "api")
    ).toBe(true)
    expect(reachesApp(edge("./local.js", "apps/api/src/local.js"), "api")).toBe(
      false
    )
    expect(reachesApp(edge("@workspace/shared", null), "api")).toBe(false)
  })
})
