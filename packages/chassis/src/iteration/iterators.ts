import type { Redis } from "ioredis"

// Iterator: walks a large collection one batch at a time without the caller
// knowing how the collection is paged. They are async generators, so a consumer
// uses a plain `for await` loop, can stop early (the generator then stops
// fetching), and never holds more than one batch in memory.

// Every key matching a glob pattern, as SCAN batches. SCAN visits the keyspace
// in small steps, unlike KEYS, which blocks Redis while it walks everything.
// A key can appear in more than one batch; callers must tolerate that.
export async function* scanKeys(
  redis: Redis,
  match: string,
  count = 100
): AsyncGenerator<string[], void, undefined> {
  let cursor = "0"
  do {
    const [next, keys] = await redis.scan(
      cursor,
      "MATCH",
      match,
      "COUNT",
      count
    )
    if (keys.length > 0) yield keys
    cursor = next
  } while (cursor !== "0")
}

export type KeysetPage<Item, Cursor> = {
  items: Item[]
  // Where the next page starts, or undefined when this was the last one.
  next: Cursor | undefined
}

// Pages of a collection fetched by keyset (an index position such as the last
// id seen) rather than OFFSET, so each page costs the same however far in it
// is and rows inserted meanwhile cannot shift or repeat the pages.
export async function* pages<Item, Cursor>(
  fetchPage: (cursor: Cursor | undefined) => Promise<KeysetPage<Item, Cursor>>
): AsyncGenerator<Item[], void, undefined> {
  let cursor: Cursor | undefined
  for (;;) {
    const page = await fetchPage(cursor)
    if (page.items.length > 0) yield page.items
    if (page.next === undefined) return
    cursor = page.next
  }
}
