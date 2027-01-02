import { test as base, type APIRequestContext } from "@playwright/test"

import { Api, signIn, type Role } from "./api"

type Options = {
  // Who the browser is signed in as; null for nobody.
  role: Role | null
}

type Fixtures = {
  api: Api
  actAs: (role: Role) => Promise<Api>
}

export const test = base.extend<Options & Fixtures>({
  role: ["owner", { option: true }],

  context: async ({ context, role }, provide) => {
    // context.request shares the browser's cookies.
    if (role) await signIn(context.request, role)
    await provide(context)
  },

  actAs: async ({ playwright }, provide) => {
    const opened: APIRequestContext[] = []
    await provide(async (role) => {
      const request = await playwright.request.newContext()
      opened.push(request)
      await signIn(request, role)
      return new Api(request)
    })
    await Promise.all(opened.map((request) => request.dispose()))
  },

  api: async ({ actAs }, provide) => {
    await provide(await actAs("owner"))
  },
})

export { expect } from "@playwright/test"
