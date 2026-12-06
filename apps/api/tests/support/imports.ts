import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"

// A static look at who imports whom, for the architecture tests. It reads the
// source rather than running it, so a rule holds for code that no test happens
// to execute.

export const REPO_ROOT = resolve(import.meta.dirname, "../../../..")

export type ImportEdge = {
  // Repo-relative path of the importing file, with "/" separators.
  file: string
  // Exactly as written: "./x.js", "zod", "@workspace/db".
  specifier: string
  // Repo-relative path of the imported file for a relative import (as written,
  // so it keeps the ".js"), null for a package.
  target: string | null
}

const IGNORED = new Set(["node_modules", ".next", "dist", ".turbo"])

function sourceFiles(directory: string): string[] {
  const found: string[] = []
  for (const name of readdirSync(directory)) {
    if (IGNORED.has(name)) continue
    const path = join(directory, name)
    if (statSync(path).isDirectory()) found.push(...sourceFiles(path))
    else if (/\.(ts|tsx)$/.test(name)) found.push(path)
  }
  return found
}

const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

// import x from "y", export * from "y", import("y"), import "y"
const SPECIFIER =
  /(?:import|export)\s[^;]*?\sfrom\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|(?:^|\n)\s*import\s+["']([^"']+)["']/g

const posix = (path: string): string => path.split(sep).join("/")

// Every import in the files under `directory` (a path relative to the repo
// root).
export function importsUnder(directory: string): ImportEdge[] {
  const edges: ImportEdge[] = []
  for (const absolute of sourceFiles(join(REPO_ROOT, directory))) {
    const file = posix(relative(REPO_ROOT, absolute))
    const source = withoutComments(readFileSync(absolute, "utf8"))
    for (const match of source.matchAll(SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? match[3]
      if (specifier === undefined) continue
      edges.push({
        file,
        specifier,
        target: specifier.startsWith(".")
          ? posix(relative(REPO_ROOT, resolve(dirname(absolute), specifier)))
          : null,
      })
    }
  }
  return edges
}

// Import cycles among the files of `edges` (relative imports only). Each cycle
// is the list of files along it, starting and ending at the same file.
export function findCycles(edges: readonly ImportEdge[]): string[][] {
  const graph = new Map<string, Set<string>>()
  const known = new Set(edges.map((edge) => edge.file))
  for (const edge of edges) {
    if (edge.target === null) continue
    // "./x.js" in a .ts source stands for x.ts (or x.tsx).
    const target = [
      edge.target.replace(/\.js$/, ".ts"),
      edge.target.replace(/\.js$/, ".tsx"),
    ].find((candidate) => known.has(candidate))
    if (target === undefined) continue
    const out = graph.get(edge.file) ?? new Set<string>()
    out.add(target)
    graph.set(edge.file, out)
  }

  const cycles: string[][] = []
  const done = new Set<string>()
  const path: string[] = []
  const onPath = new Set<string>()

  const visit = (file: string): void => {
    if (onPath.has(file)) {
      cycles.push([...path.slice(path.indexOf(file)), file])
      return
    }
    if (done.has(file)) return
    onPath.add(file)
    path.push(file)
    for (const next of graph.get(file) ?? []) visit(next)
    path.pop()
    onPath.delete(file)
    done.add(file)
  }

  for (const file of graph.keys()) visit(file)
  return cycles
}
