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
import { useLoginForm } from "@/features/auth/hooks"

// Validation runs when a field is left (see useLoginForm), every error is tied to its field with
// aria-describedby, the submit button shows its own progress instead of changing label width,
// and the password field has a show/hide toggle that never changes the stored value.
export default function LoginPage() {
  const { form, onSubmit } = useLoginForm()
  const { errors, isSubmitting } = form.formState

  return (
    <Card className="m-auto sm:max-w-md">
      <CardHeader>
        <CardTitle className="text-lg font-semibold">Sign in</CardTitle>
        <CardDescription>
          Enter your credentials to open your workspace.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          id="login-form"
          onSubmit={onSubmit}
          noValidate
          aria-describedby={errors.root ? "login-form-error" : undefined}
        >
          <FieldGroup>
            <Field data-invalid={errors.email !== undefined}>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input
                id="email"
                type="email"
                inputMode="email"
                autoComplete="username"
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
                autocompleteMode="current"
                aria-invalid={errors.password !== undefined}
                aria-describedby={errors.password ? "password-error" : undefined}
                {...form.register("password")}
              />
              <FieldError id="password-error" errors={[errors.password]} />
            </Field>

            <FieldError id="login-form-error" errors={[errors.root]} />
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="flex-col gap-4">
        <Button
          type="submit"
          form="login-form"
          className="w-full"
          loading={isSubmitting}
          loadingLabel="Signing in…"
        >
          Sign in
        </Button>
        <p className="text-sm text-muted-foreground">
          No account?{" "}
          <Link
            href="/register"
            className="focus-ring rounded-sm text-foreground underline underline-offset-4"
          >
            Create one
          </Link>
        </p>
      </CardFooter>
    </Card>
  )
}
