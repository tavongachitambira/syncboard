"use client"

import { useSyncExternalStore } from "react"
import { useTheme } from "next-themes"
import { MonitorIcon, MoonIcon, SunIcon, UserIcon } from "lucide-react"

import { RadioCard, RadioGroup } from "@components/radio-group"
import {
  SettingsLayout,
  SettingsRow,
  SettingsSection,
} from "@components/settings"
import { useSession } from "@/features/dashboard/session"

const NAV = [
  { id: "appearance", label: "Appearance", icon: <SunIcon className="size-4" /> },
  { id: "account", label: "Account", icon: <UserIcon className="size-4" /> },
] as const

const noop = () => () => {}

// Two sections, two honest save models: appearance applies the moment you pick (and "Changed"
// plus the reset button show when it differs from the default), account details are read-only
// until profile editing exists.
export default function SettingsPage() {
  const { user, organization } = useSession()
  const { theme, setTheme } = useTheme()
  // next-themes only knows the stored theme on the client; render "system" until then so the
  // server and first client render agree.
  const mounted = useSyncExternalStore(noop, () => true, () => false)
  const current = mounted ? (theme ?? "system") : "system"

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Changes to appearance apply immediately and stay on this device.
        </p>
      </header>
      <SettingsLayout nav={NAV}>
        <SettingsSection
          id="appearance"
          title="Appearance"
          description="How SyncBoard looks on this device."
        >
          <SettingsRow
            label="Theme"
            description="Follows your device unless you choose one."
            keywords="dark light mode color scheme"
            changed={current !== "system"}
            onReset={() => setTheme("system")}
            stacked
          >
            <RadioGroup
              aria-label="Theme"
              value={current}
              onValueChange={setTheme}
              className="grid-cols-1 sm:grid-cols-3"
            >
              <RadioCard
                value="system"
                title={
                  <span className="inline-flex items-center gap-1.5">
                    <MonitorIcon className="size-4" />
                    System
                  </span>
                }
              />
              <RadioCard
                value="light"
                title={
                  <span className="inline-flex items-center gap-1.5">
                    <SunIcon className="size-4" />
                    Light
                  </span>
                }
              />
              <RadioCard
                value="dark"
                title={
                  <span className="inline-flex items-center gap-1.5">
                    <MoonIcon className="size-4" />
                    Dark
                  </span>
                }
              />
            </RadioGroup>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection
          id="account"
          title="Account"
          description="Who you are signed in as."
        >
          <SettingsRow label="Name" keywords="display name profile">
            <span className="text-sm">{user.displayName}</span>
          </SettingsRow>
          <SettingsRow label="Email" keywords="address login">
            <span className="text-sm">{user.email}</span>
          </SettingsRow>
          <SettingsRow label="Role" description="Set by an owner of the organization.">
            <span className="text-sm capitalize">{user.role.toLowerCase()}</span>
          </SettingsRow>
          <SettingsRow label="Organization" keywords="workspace company team">
            <span className="text-sm">{organization.name}</span>
          </SettingsRow>
        </SettingsSection>
      </SettingsLayout>
    </div>
  )
}
