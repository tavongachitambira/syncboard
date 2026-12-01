"use client"

import { useMemo, useState } from "react"
import { BellIcon, PlusIcon, SlidersHorizontalIcon, UserCheckIcon } from "lucide-react"

import { Button } from "@components/button"
import {
  CommandPaletteProvider,
  CommandPaletteTrigger,
  type CommandItem,
} from "@components/command"
import { RadioCard, RadioGroup } from "@components/radio-group"
import {
  AdvancedSettings,
  ResetAllButton,
  SettingsLayout,
  SettingsRow,
  SettingsSaveBar,
  SettingsSection,
  useSettingsForm,
} from "@components/settings"
import { toast } from "@components/sonner"
import {
  CompletionMeter,
  StepIndicator,
  StepPanel,
  StepperComplete,
  WizardFooter,
  useWizard,
  type WizardStep,
} from "@components/stepper"
import { SliderField } from "@components/slider"
import { Switch } from "@components/switch"
import { Textarea } from "@components/textarea"
import { ValidatedInput } from "@components/validated-input"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

function WizardDemo() {
  const [name, setName] = useState("")
  const [rotation, setRotation] = useState("weekly")
  const [emails, setEmails] = useState("")

  const steps = useMemo<WizardStep[]>(
    () => [
      {
        id: "workspace",
        label: "Name your workspace",
        description: "This is what your team sees in the sidebar.",
        minutes: 1,
        blockers: () => (name.trim() === "" ? ["Enter a workspace name to continue."] : []),
      },
      {
        id: "rotation",
        label: "Set the on-call rotation",
        description: "You can change this later in Settings.",
        minutes: 1,
      },
      {
        id: "invite",
        label: "Invite your team",
        description: "Skip it and invite people when you are ready.",
        optional: true,
        minutes: 2,
      },
    ],
    [name]
  )

  const wizard = useWizard({
    steps,
    onComplete: async () => {
      await wait(900)
    },
  })

  if (wizard.status === "complete") {
    return (
      <StepperComplete
        title="Your workspace is ready"
        description="Open the first incident whenever you like."
        details={[
          { label: "Workspace", value: name },
          { label: "Rotation", value: rotation },
          { label: "Invites", value: emails.trim() === "" ? "None yet" : "Queued" },
        ]}
      >
        <Button
          variant="outline"
          onClick={() => {
            wizard.reset()
            setName("")
            setEmails("")
          }}
        >
          Start over
        </Button>
      </StepperComplete>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <StepIndicator wizard={wizard} />
      <StepPanel wizard={wizard}>
        {wizard.step.id === "workspace" ? (
          <ValidatedInput
            label="Workspace name"
            placeholder="Acme Engineering"
            autoComplete="organization"
            value={name}
            onChange={(event) => setName(event.target.value)}
            error={wizard.attempted && name.trim() === "" ? "Enter a workspace name to continue." : undefined}
          />
        ) : wizard.step.id === "rotation" ? (
          <RadioGroup
            aria-label="On-call rotation"
            value={rotation}
            onValueChange={setRotation}
            className="grid gap-2 sm:grid-cols-3"
          >
            <RadioCard value="daily" title="Daily" description="A new person each day." />
            <RadioCard value="weekly" title="Weekly" description="Hand over every Monday." />
            <RadioCard value="follow-the-sun" title="Follow the sun" description="Across time zones." />
          </RadioGroup>
        ) : (
          <Textarea
            aria-label="Teammate emails"
            placeholder="One email per line"
            rows={4}
            value={emails}
            onChange={(event) => setEmails(event.target.value)}
          />
        )}
      </StepPanel>
      <WizardFooter
        wizard={wizard}
        finishLabel="Create workspace"
        onSaveExit={() => toast.info("Progress saved. Pick up where you left off.")}
      />
    </div>
  )
}

function MeterDemo() {
  const [done, setDone] = useState<Record<string, boolean>>({ account: true })
  const items = [
    { id: "account", label: "Create your account", done: done.account === true },
    {
      id: "incident",
      label: "Open your first incident",
      done: done.incident === true,
      hint: "Takes about a minute",
      action: { label: "Open incident", onSelect: () => setDone((d) => ({ ...d, incident: true })) },
    },
    {
      id: "invite",
      label: "Invite a teammate",
      done: done.invite === true,
      action: { label: "Invite", onSelect: () => setDone((d) => ({ ...d, invite: true })) },
    },
    {
      id: "rotation",
      label: "Set the on-call rotation",
      done: done.rotation === true,
      action: { label: "Set up", onSelect: () => setDone((d) => ({ ...d, rotation: true })) },
    },
  ]
  return (
    <div className="max-w-md">
      <CompletionMeter title="Get set up" items={items} onDismiss={() => toast.info("Hidden. Find it again in Settings.")} />
    </div>
  )
}

type Prefs = { digest: string; quiet: boolean; threshold: number; note: string }
const DEFAULT_PREFS: Prefs = { digest: "daily", quiet: false, threshold: 40, note: "" }

const SETTINGS_NAV = [
  { id: "demo-notifications", label: "Notifications", icon: <BellIcon className="size-4" /> },
  { id: "demo-alerts", label: "Alerts", icon: <SlidersHorizontalIcon className="size-4" /> },
] as const

function SettingsDemo() {
  const form = useSettingsForm<Prefs>({
    initial: { ...DEFAULT_PREFS, digest: "weekly" },
    defaults: DEFAULT_PREFS,
    save: async () => {
      await wait(800)
      toast.success("Settings saved")
    },
  })
  return (
    <div className="flex flex-col gap-3">
      <SettingsLayout nav={SETTINGS_NAV}>
        <SettingsSection
          id="demo-notifications"
          title="Notifications"
          description="Search for “digest” or “night”."
          action={<ResetAllButton form={form} />}
        >
          <SettingsRow
            label="Email digest"
            description="How often you hear from us about quiet incidents."
            keywords="summary email frequency"
            changed={form.isChanged("digest")}
            onReset={() => form.reset("digest")}
            stacked
          >
            <RadioGroup
              aria-label="Email digest"
              value={form.values.digest}
              onValueChange={(value) => form.set("digest", value)}
              className="grid gap-2 sm:grid-cols-3"
            >
              <RadioCard value="off" title="Off" />
              <RadioCard value="daily" title="Daily" />
              <RadioCard value="weekly" title="Weekly" />
            </RadioGroup>
          </SettingsRow>
          <SettingsRow
            label="Quiet overnight"
            description="Hold non-critical pages from 22:00 to 07:00."
            keywords="night sleep do not disturb"
            changed={form.isChanged("quiet")}
            onReset={() => form.reset("quiet")}
          >
            <Switch
              aria-label="Quiet overnight"
              checked={form.values.quiet}
              onCheckedChange={(value) => form.set("quiet", value)}
            />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection id="demo-alerts" title="Alerts" description="Tuning, for when the defaults are not right.">
          <AdvancedSettings label="Advanced" description="Most teams never change these.">
            <SettingsRow
              label="Alert threshold"
              description="Page when error rate passes this."
              keywords="error rate percent"
              changed={form.isChanged("threshold")}
              onReset={() => form.reset("threshold")}
              stacked
            >
              <SliderField
                label="Alert threshold"
                min={0}
                max={100}
                step={1}
                value={[form.values.threshold]}
                onValueChange={([value]) => form.set("threshold", value ?? 0)}
                format={(value) => `${value}%`}
                withInput
              />
            </SettingsRow>
          </AdvancedSettings>
        </SettingsSection>
      </SettingsLayout>
      <SettingsSaveBar form={form} />
      <DemoLabel>Change something: the save bar appears, Cmd/Ctrl+S saves, leaving warns.</DemoLabel>
    </div>
  )
}

const INCIDENTS = [
  { id: "INC-248", label: "INC-248 Checkout latency spike" },
  { id: "INC-247", label: "INC-247 Webhook retries failing" },
  { id: "INC-246", label: "INC-246 Search index behind" },
  { id: "INC-245", label: "INC-245 Avatar uploads time out" },
] as const

function CommandDemo() {
  const items = useMemo<CommandItem[]>(
    () => [
      {
        id: "create",
        label: "Create incident",
        group: "Actions",
        icon: <PlusIcon />,
        shortcut: ["C"],
        suggested: true,
        keywords: ["new", "open", "declare"],
        perform: () => void toast.info("Create incident"),
      },
      {
        id: "assign",
        label: "Assign to me",
        group: "Actions",
        icon: <UserCheckIcon />,
        keywords: ["owner", "take"],
        perform: () => void toast.info("Assigned to you"),
      },
      {
        id: "resolve",
        label: "Resolve incident",
        group: "Actions",
        disabled: true,
        disabledReason: "Open an incident first",
      },
      {
        id: "severity",
        label: "Set severity",
        group: "Actions",
        items: [
          { id: "sev-critical", label: "Critical", perform: () => void toast.info("Severity: Critical") },
          { id: "sev-high", label: "High", perform: () => void toast.info("Severity: High") },
          { id: "sev-medium", label: "Medium", perform: () => void toast.info("Severity: Medium") },
          { id: "sev-low", label: "Low", perform: () => void toast.info("Severity: Low") },
        ],
      },
    ],
    []
  )

  return (
    <CommandPaletteProvider
      items={items}
      recentKey="syncboard:patterns:recent"
      placeholder="Search incidents or run a command"
      loadItems={async (query) => {
        await wait(350)
        const needle = query.trim().toLowerCase()
        if (needle === "") return []
        return INCIDENTS.filter((incident) => incident.label.toLowerCase().includes(needle)).map(
          (incident) => ({
            id: incident.id,
            label: incident.label,
            group: "Incidents",
            hint: "Incident",
            perform: () => void toast.info(`Open ${incident.id}`),
          })
        )
      }}
    >
      <DemoRow>
        <CommandPaletteTrigger />
        <DemoLabel>
          Or press Cmd+K / Ctrl+K. Try “check”, “sev”, or an incident number; Escape steps back.
        </DemoLabel>
      </DemoRow>
    </CommandPaletteProvider>
  )
}

export function Flows() {
  return (
    <PatternGroup
      id="flows"
      title="Flows"
      description="Multi-step and whole-page patterns: setup, onboarding, settings and the command palette."
    >
      <PatternBlock
        id="wizard"
        title="Multi-step form"
        note="Progress that starts ahead of zero, a visible reason when Continue is unavailable, optional steps you can skip, and focus moved to the new step’s heading."
      >
        <WizardDemo />
      </PatternBlock>

      <PatternBlock
        id="completion-meter"
        title="Setup checklist"
        note="A short list with one next step per row, dismissible, and a count that is never fake."
      >
        <MeterDemo />
      </PatternBlock>

      <PatternBlock
        id="settings"
        title="Settings page"
        note="Search, a sticky save bar with an unsaved count, per-row reset, and advanced options folded away."
      >
        <SettingsDemo />
      </PatternBlock>

      <PatternBlock
        id="command-palette"
        title="Command palette"
        note="Fuzzy search with highlighted matches, recents, nested commands, disabled commands that say why, and async results with an inline spinner."
      >
        <CommandDemo />
      </PatternBlock>
    </PatternGroup>
  )
}
