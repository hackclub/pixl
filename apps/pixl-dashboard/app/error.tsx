"use client";

import { ErrorPanel, type ErrorPageProps } from "@/components/error-panel";

export default function Error(props: ErrorPageProps) {
  return (
    <main className="px-[20px] py-20">
      <ErrorPanel {...props} />
    </main>
  );
}
