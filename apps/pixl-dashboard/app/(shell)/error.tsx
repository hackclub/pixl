"use client";

// One page failing keeps the nav, wallet and banners: the layout around this
// boundary already owns <main>.
import { ErrorPanel, type ErrorPageProps } from "@/components/error-panel";

export default function ShellError(props: ErrorPageProps) {
  return <ErrorPanel {...props} />;
}
