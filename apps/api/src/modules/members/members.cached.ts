import { createCachingProxy } from "@workspace/chassis"
import { createCache } from "../../lib/infrastructure.js"
import { membersService, type MembersService } from "./members.service.js"

const listKey = (organizationId: string): string => `members:${organizationId}`

// Proxy: the member list feeds every assignee picker, so it is served from the
// cache (cache-aside). Role changes and removals change it and drop it.
// Inviting does not: an invitation is not a member until it is accepted.
export const cachedMembers: MembersService = createCachingProxy(
  membersService,
  createCache("members"),
  {
    reads: {
      listMembers: { key: listKey, ttlSeconds: 30 },
    },
    writes: {
      updateMemberRole: {
        invalidates: (organizationId) => [listKey(organizationId)],
      },
      removeMember: {
        invalidates: (organizationId) => [listKey(organizationId)],
      },
    },
  }
)
