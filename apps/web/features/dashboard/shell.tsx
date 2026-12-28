"use client"

import { useCallback, useMemo, type ReactNode } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { useTheme } from "next-themes"
import {
  LayoutDashboardIcon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  SettingsIcon,
  SirenIcon,
  SunIcon,
  SunMoonIcon,
} from "lucide-react"

import { Avatar, AvatarFallback, getInitials } from "@components/avatar"
import { Button } from "@components/button"
import {
  CommandPaletteProvider,
  CommandPaletteTrigger,
  type CommandItem,
} from "@components/command"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@components/dropdown-menu"
import { ErrorState } from "@components/error-state"
import { BottomTabs, HeaderCluster, SidebarNav, type NavItem } from "@components/nav"
import { Skeleton } from "@components/skeleton"
import { Logo } from "@/components/logo"
import { logout } from "@/features/auth/api"
import { canRespond } from "@/features/incidents/permissions"
import { SessionProvider, useSessionState } from "./session"

const NAV: readonly NavItem[] = [
  { href: "/dashboard", label: "Overview", icon: <LayoutDashboardIcon />, exact: true },
  { href: "/dashboard/incidents", label: "Incidents", icon: <SirenIcon /> },
  { href: "/dashboard/settings", label: "Settings", icon: <SettingsIcon /> },
]

function UserMenu({ name, email, id }: { name: string; email: string; id: string }) {
  const router = useRouter()
  const { theme, setTheme } = useTheme()

  async function signOut() {
    await logout()
    router.replace("/login")
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Account menu for ${name}`}>
          <Avatar size="sm">
            <AvatarFallback seed={id}>{getInitials(name)}</AvatarFallback>
          </Avatar>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuLabel className="flex flex-col">
          <span className="text-sm font-medium text-foreground">{name}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">{email}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/dashboard/settings">
            <SettingsIcon />
            Settings
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="system">
            <MonitorIcon />
            System
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="light">
            <SunIcon />
            Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <MoonIcon />
            Dark
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void signOut()}>
          <LogOutIcon />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ShellFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const router = useRouter()
  const { setTheme } = useTheme()
  const { state, retry } = useSessionState()

  const canCreate =
    state.status === "ready" && canRespond(state.session.user.role)

  const signOut = useCallback(async () => {
    await logout()
    router.replace("/login")
  }, [router])

  // Every command also exists as a visible control (the nav, the user menu); the palette is
  // the fast path, never the only one.
  const commands = useMemo<CommandItem[]>(
    () => [
      {
        id: "go-overview",
        label: "Go to Overview",
        group: "Navigate",
        icon: <LayoutDashboardIcon />,
        keywords: ["home", "dashboard", "incidents"],
        suggested: true,
        perform: () => router.push("/dashboard"),
      },
      {
        id: "go-incidents",
        label: "Go to Incidents",
        group: "Navigate",
        icon: <SirenIcon />,
        keywords: ["outages", "alerts", "list", "search"],
        suggested: true,
        perform: () => router.push("/dashboard/incidents"),
      },
      ...(canCreate
        ? [
            {
              id: "create-incident",
              label: "Create incident",
              group: "Actions",
              icon: <PlusIcon />,
              keywords: ["new", "declare", "open", "report"],
              suggested: true,
              perform: () => router.push("/dashboard/incidents/new"),
            },
          ]
        : []),
      {
        id: "go-settings",
        label: "Go to Settings",
        group: "Navigate",
        icon: <SettingsIcon />,
        keywords: ["preferences", "account", "appearance"],
        suggested: true,
        perform: () => router.push("/dashboard/settings"),
      },
      {
        id: "theme",
        label: "Change theme",
        group: "Preferences",
        icon: <SunMoonIcon />,
        keywords: ["dark", "light", "appearance", "mode"],
        items: [
          { id: "theme-system", label: "Use system theme", icon: <MonitorIcon />, perform: () => setTheme("system") },
          { id: "theme-light", label: "Light", icon: <SunIcon />, perform: () => setTheme("light") },
          { id: "theme-dark", label: "Dark", icon: <MoonIcon />, perform: () => setTheme("dark") },
        ],
      },
      {
        id: "sign-out",
        label: "Sign out",
        group: "Account",
        icon: <LogOutIcon />,
        perform: signOut,
      },
    ],
    [canCreate, router, setTheme, signOut]
  )

  const user = state.status === "ready" ? state.session.user : null
  const organization = state.status === "ready" ? state.session.organization.name : null

  return (
    <CommandPaletteProvider items={commands} placeholder="Go to a page or run a command">
      <div className="flex flex-1">
        <div className="sticky top-0 hidden h-svh md:block">
          <SidebarNav
            sections={[{ items: NAV }]}
            current={pathname}
            as={Link}
            header={
              <div className="flex h-10 items-center px-1">
                <Logo href="/dashboard" />
              </div>
            }
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <HeaderCluster
            start={
              <>
                <Logo href="/dashboard" className="md:hidden" />
                {organization ? (
                  <span className="truncate text-sm font-medium max-md:hidden">{organization}</span>
                ) : (
                  <Skeleton className="h-4 w-28 max-md:hidden" />
                )}
              </>
            }
            end={
              <>
                <CommandPaletteTrigger />
                {user ? (
                  <UserMenu name={user.displayName} email={user.email} id={user.id} />
                ) : (
                  <Skeleton className="size-8 rounded-full" />
                )}
              </>
            }
          />
          <main
            id="main"
            className="mx-auto w-full max-w-5xl flex-1 px-4 py-6 pb-24 sm:px-6 md:pb-8"
          >
            {state.status === "ready" ? (
              children
            ) : state.status === "failed" ? (
              <ErrorState
                className="mx-auto mt-10"
                title="We couldn't load your session"
                description="Check your connection and try again. If you were signed out, sign in again."
                action={<Button onClick={retry}>Try again</Button>}
                secondaryAction={
                  <Button asChild variant="outline">
                    <Link href="/login">Sign in again</Link>
                  </Button>
                }
              />
            ) : (
              <div className="flex flex-col gap-4" aria-busy="true">
                <span className="sr-only" role="status">
                  Loading your workspace
                </span>
                <Skeleton className="h-6 w-48" />
                <Skeleton className="h-4 w-72 max-w-full" />
                <Skeleton className="h-40 w-full" />
              </div>
            )}
          </main>
        </div>
      </div>
      <BottomTabs items={NAV} current={pathname} as={Link} />
    </CommandPaletteProvider>
  )
}

export function DashboardShell({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      <ShellFrame>{children}</ShellFrame>
    </SessionProvider>
  )
}
