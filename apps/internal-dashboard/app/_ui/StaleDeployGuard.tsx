"use client";

import { useEffect } from "react";
import { isStaleDeployError, reloadForStaleDeploy } from "@/app/_ui/staleDeploy";

// A stale server action call that nothing catches rejects with no error
// boundary around it. app/error.tsx only sees render errors, so reload here
// too. Calls that already catch their error (actionErrorMessage) keep showing
// their own message and never reach this listener.
export default function StaleDeployGuard() {
  useEffect(() => {
    const onRejection = (e: PromiseRejectionEvent) => {
      if (isStaleDeployError(e.reason)) reloadForStaleDeploy();
    };
    window.addEventListener("unhandledrejection", onRejection);
    return () => window.removeEventListener("unhandledrejection", onRejection);
  }, []);
  return null;
}
