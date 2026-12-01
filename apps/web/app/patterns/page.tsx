import type { Metadata } from "next"
import { notFound } from "next/navigation"

import { Gallery } from "@/features/patterns/gallery"

export const metadata: Metadata = {
  title: "Patterns",
  robots: { index: false, follow: false },
}

// Read per request so ENABLE_PATTERN_GALLERY is a runtime switch, not a build-time one.
export const dynamic = "force-dynamic"

// Dev-only: a living index of every pattern the UI kit implements. It 404s in production
// unless ENABLE_PATTERN_GALLERY=true.
export default function PatternsPage() {
  if (
    process.env.NODE_ENV === "production" &&
    process.env.ENABLE_PATTERN_GALLERY !== "true"
  ) {
    notFound()
  }
  return <Gallery />
}
