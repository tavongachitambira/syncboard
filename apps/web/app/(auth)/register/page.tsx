"use client"

import Link from "next/link"
import { Button } from "@components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@components/card"
import { Field, FieldError, FieldGroup, FieldLabel } from "@components/field"
import { Input } from "@components/input"
import { PasswordInput } from "@components/password-input"
import { useRegisterForm } from "@/features/auth/hooks"

// Same rules as the sign-in form, plus coaching for the new password: a live checklist that
// mirrors the server's rules (8+ characters), a strength estimate, and a generated option.
export default function RegisterPage() {
  const { form, onSubmit } = useRegisterForm()
  const { errors, isSubmitting } = form.formState

  return (
    <Card className="m-auto sm:max-w-md">
      <CardHeader>
        <CardTitle className="text-lg font-semibold">
          Create your account
        </CardTitle>
        <CardDescription>
          Set up your organization, invite your team, and start collaborating.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          id="register-form"
          onSubmit={onSubmit}
          noValidate
          aria-describedby={errors.root ? "register-form-error" : undefined}
        >
          <FieldGroup>
            <Field data-invalid={errors.organizationName !== undefined}>
              <FieldLabel htmlFor="organization-name">
                Organization name
              </FieldLabel>
              <Input
                id="organization-name"
                autoComplete="organization"
                placeholder="Acme Inc"
                aria-invalid={errors.organizationName !== undefined}
                aria-describedby={
                  errors.organizationName ? "organization-name-error" : undefined
                }
                {...form.register("organizationName")}
              />
              <FieldError
                id="organization-name-error"
                errors={[errors.organizationName]}
              />
            </Field>

            <Field data-invalid={errors.displayName !== undefined}>
              <FieldLabel htmlFor="display-name">Your name</FieldLabel>
              <Input
                id="display-name"
                autoComplete="name"
                placeholder="Alex Rivera"
                aria-invalid={errors.displayName !== undefined}
                aria-describedby={
                  errors.displayName ? "display-name-error" : undefined
                }
                {...form.register("displayName")}
              />
              <FieldError id="display-name-error" errors={[errors.displayName]} />
            </Field>

            <Field data-invalid={errors.email !== undefined}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input
                id="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="you@example.com"
                aria-invalid={errors.email !== undefined}
                aria-describedby={errors.email ? "email-error" : undefined}
                {...form.register("email")}
              />
              <FieldError id="email-error" errors={[errors.email]} />
            </Field>

            <Field data-invalid={errors.password !== undefined}>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <PasswordInput
                id="password"
                autocompleteMode="new"
                showStrength
                minLength={8}
                onGenerate={(generated) =>
                  form.setValue("password", generated, {
                    shouldDirty: true,
                    shouldTouch: true,
                    shouldValidate: true,
                  })
                }
                aria-invalid={errors.password !== undefined}
                aria-describedby={errors.password ? "password-error" : undefined}
                {...form.register("password")}
              />
              <FieldError id="password-error" errors={[errors.password]} />
            </Field>

            <FieldError id="register-form-error" errors={[errors.root]} />
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="flex-col gap-4">
        <Button
          type="submit"
          form="register-form"
          className="w-full"
          loading={isSubmitting}
          loadingLabel="Creating account…"
        >
          Create account
        </Button>
        <p className="text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link
            href="/login"
            className="focus-ring rounded-sm text-foreground underline underline-offset-4"
          >
            Sign in
          </Link>
        </p>
      </CardFooter>
    </Card>
  )
}
