"use client"

import { useState } from "react"
import { useFieldValidation } from "@workspace/ui/hooks/use-field-validation"

import { Checkbox } from "@components/checkbox"
import { Field, FieldDescription, FieldLabel } from "@components/field"
import { MaskedInput, isMaskComplete } from "@components/masked-input"
import { OtpInput, ResendCode } from "@components/otp-input"
import { PasswordInput } from "@components/password-input"
import { RadioCard, RadioGroup } from "@components/radio-group"
import { SliderField } from "@components/slider"
import { toast } from "@components/sonner"
import { StarRating } from "@components/star-rating"
import { SwitchField } from "@components/switch"
import { Textarea } from "@components/textarea"
import { ValidatedInput } from "@components/validated-input"
import { DemoLabel, DemoRow, PatternBlock, PatternGroup } from "../pattern-block"

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

function ValidationDemo() {
  const [email, setEmail] = useState("")
  const emailField = useFieldValidation({
    value: email,
    validate: (value) =>
      value.trim() === ""
        ? "Enter your work email."
        : /^\S+@\S+\.\S+$/.test(value)
          ? undefined
          : "That doesn't look like an email address. Check for a missing @ or domain.",
  })

  const [slug, setSlug] = useState("")
  const slugField = useFieldValidation({
    value: slug,
    validate: (value) =>
      value.length < 3
        ? "Use at least 3 characters."
        : /^[a-z0-9-]+$/.test(value)
          ? undefined
          : "Use lowercase letters, numbers and dashes only.",
    validateAsync: async (value) => {
      await wait(700)
      return value === "acme" ? "That workspace URL is taken. Try acme-eng." : undefined
    },
  })

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <ValidatedInput
        label="Work email"
        type="email"
        autoComplete="off"
        placeholder="name@company.com"
        description="Nothing is flagged while you type. Tab out to validate."
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        onBlur={emailField.onBlur}
        error={emailField.error}
        status={emailField.status}
      />
      <ValidatedInput
        label="Workspace URL"
        autoComplete="off"
        placeholder="acme-eng"
        description="Try “acme” to see the server check."
        value={slug}
        onChange={(event) => setSlug(event.target.value.toLowerCase())}
        onBlur={slugField.onBlur}
        error={slugField.error}
        status={slugField.status}
      />
      <ValidatedInput label="Locked while saving" value="Checkout latency spike" loading readOnly />
      <ValidatedInput label="Nickname" optional placeholder="Optional" />
    </div>
  )
}

function PasswordDemo() {
  const [password, setPassword] = useState("")
  return (
    <Field>
      <FieldLabel htmlFor="gallery-password">New password</FieldLabel>
      <PasswordInput
        id="gallery-password"
        autocompleteMode="new"
        showStrength
        minLength={8}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        onGenerate={setPassword}
      />
      <FieldDescription>Show/hide, a strength meter that names what is missing, and a generator.</FieldDescription>
    </Field>
  )
}

function SwitchDemo() {
  const [email, setEmail] = useState(true)
  const [emailPending, setEmailPending] = useState(false)
  const [night, setNight] = useState(false)
  const [nightPending, setNightPending] = useState(false)
  const [nightError, setNightError] = useState<string>()

  async function toggleEmail(next: boolean) {
    setEmail(next)
    setEmailPending(true)
    await wait(700)
    setEmailPending(false)
  }

  async function toggleNight(next: boolean) {
    setNightError(undefined)
    setNight(next)
    setNightPending(true)
    await wait(900)
    setNightPending(false)
    // This one always fails, to show the rollback and the reason.
    setNight(!next)
    setNightError("Couldn't save. Your setting is unchanged.")
  }

  return (
    <div className="flex max-w-xl flex-col gap-4">
      <SwitchField
        label="Email me about new incidents"
        description="Applies the moment you flip it."
        checked={email}
        pending={emailPending}
        onCheckedChange={toggleEmail}
      />
      <SwitchField
        label="Page me overnight"
        description="This demo always fails, so you can see the rollback."
        checked={night}
        pending={nightPending}
        error={nightError}
        onCheckedChange={toggleNight}
      />
    </div>
  )
}

function ChoiceDemo() {
  const [level, setLevel] = useState("mine")
  const [checked, setChecked] = useState<Record<string, boolean>>({ a: true, b: false })
  const all = Object.values(checked).every(Boolean)
  const some = Object.values(checked).some(Boolean)
  return (
    <div className="flex flex-col gap-4">
      <RadioGroup
        aria-label="Notification level"
        value={level}
        onValueChange={setLevel}
        className="grid gap-2 sm:grid-cols-3"
      >
        <RadioCard value="all" title="Everything" description="Every update on every incident." />
        <RadioCard value="mine" title="Mine" description="Incidents you own or watch." />
        <RadioCard value="none" title="Nothing" description="You can still open the app." disabled />
      </RadioGroup>
      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={all ? true : some ? "indeterminate" : false}
            onCheckedChange={(value) => setChecked({ a: value === true, b: value === true })}
          />
          Select all
        </label>
        {(["a", "b"] as const).map((key) => (
          <label key={key} className="flex items-center gap-2 ps-6 text-sm">
            <Checkbox
              checked={checked[key] ?? false}
              onCheckedChange={(value) => setChecked({ ...checked, [key]: value === true })}
            />
            {key === "a" ? "Incident opened" : "Incident resolved"}
          </label>
        ))}
      </div>
    </div>
  )
}

function OtpDemo() {
  const [code, setCode] = useState("")
  const [status, setStatus] = useState<"idle" | "error" | "verified">("idle")
  return (
    <div className="flex flex-col gap-3">
      <OtpInput
        value={code}
        onChange={(next) => {
          setCode(next)
          setStatus("idle")
        }}
        status={status}
        onComplete={(done) => setStatus(done === "123456" ? "verified" : "error")}
      />
      <DemoLabel>Type 123456 for success, anything else for the error shake. Paste works.</DemoLabel>
      <ResendCode seconds={10} onResend={() => toast.info("New code sent")} />
    </div>
  )
}

function MaskDemo() {
  const [phone, setPhone] = useState("")
  const [card, setCard] = useState("")
  const [ref, setRef] = useState("")
  const [touched, setTouched] = useState(false)
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="mask-phone" className="text-sm font-medium">
          Phone
        </label>
        <MaskedInput
          id="mask-phone"
          mask="(999) 999-9999"
          value={phone}
          onValueChange={setPhone}
          onBlur={() => setTouched(true)}
          aria-invalid={touched && phone !== "" && !isMaskComplete(phone, "(999) 999-9999")}
        />
        <p className="text-xs text-muted-foreground">Stored raw: {phone || "nothing yet"}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="mask-card" className="text-sm font-medium">
          Card number
        </label>
        <MaskedInput id="mask-card" mask="9999 9999 9999 9999" value={card} onValueChange={setCard} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="mask-ref" className="text-sm font-medium">
          Incident reference
        </label>
        <MaskedInput id="mask-ref" mask="INC-9999" value={ref} onValueChange={setRef} />
      </div>
    </div>
  )
}

function RangeDemo() {
  const [threshold, setThreshold] = useState([40])
  const [band, setBand] = useState([9, 17])
  const [rating, setRating] = useState(3)
  const [half, setHalf] = useState(3.5)
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <SliderField
        label="Alert threshold"
        description="Arrow keys step by 1; Shift+arrow steps by 10."
        min={0}
        max={100}
        step={1}
        value={threshold}
        onValueChange={setThreshold}
        format={(value) => `${value}%`}
        withInput
      />
      <SliderField
        label="Working hours"
        min={0}
        max={24}
        step={1}
        value={band}
        onValueChange={setBand}
        format={(value) => `${String(value).padStart(2, "0")}:00`}
      />
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Postmortem rating</span>
        <StarRating value={rating} onValueChange={setRating} label="Postmortem rating" />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Half stars</span>
        <StarRating value={half} onValueChange={setHalf} precision={0.5} label="Half-star rating" />
      </div>
    </div>
  )
}

export function Forms() {
  return (
    <PatternGroup
      id="forms"
      title="Forms"
      description="Inputs that reward early and punish late, never trap, and say exactly what is wrong."
    >
      <PatternBlock
        id="validation"
        title="Validation timing"
        note="Nothing is red on keystroke one. Validate on blur; once a field has errored, revalidate live so the message clears the moment it is fixed. Server checks wait for the sync rules."
      >
        <ValidationDemo />
      </PatternBlock>

      <PatternBlock
        id="password"
        title="Password"
        note="Never blocks paste, shows what to add instead of a colour, and lets password managers fill it."
      >
        <PasswordDemo />
      </PatternBlock>

      <PatternBlock
        id="switches"
        title="Switches"
        note="Applies instantly, shows a pending state, and rolls back with a reason when the save fails."
      >
        <SwitchDemo />
      </PatternBlock>

      <PatternBlock
        id="choices"
        title="Radio cards and checkboxes"
        note="The whole card is the target. “Select all” is tri-state when only some children are on."
      >
        <ChoiceDemo />
      </PatternBlock>

      <PatternBlock
        id="otp"
        title="One-time code"
        note="Auto-advances, accepts a pasted code, backspace walks back, and the resend button shows its countdown."
      >
        <OtpDemo />
      </PatternBlock>

      <PatternBlock
        id="masks"
        title="Input masks"
        note="The caret stays where you typed, paste is reformatted not rejected, and the stored value is raw."
      >
        <MaskDemo />
      </PatternBlock>

      <PatternBlock
        id="sliders-ratings"
        title="Sliders and ratings"
        note="A visible value, keyboard steps, and a typed input when precision matters."
      >
        <RangeDemo />
      </PatternBlock>

      <PatternBlock id="textarea" title="Text area" note="Grows with content up to a limit; 16px on touch so iOS does not zoom.">
        <DemoRow>
          <div className="w-full max-w-xl">
            <Textarea aria-label="Update" placeholder="Share an update with everyone on this incident" rows={3} />
          </div>
        </DemoRow>
      </PatternBlock>
    </PatternGroup>
  )
}
