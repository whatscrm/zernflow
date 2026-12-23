"use client";

import { useSyncExternalStore } from "react";

let clock = 0;
function subscribeClock(onChange: () => void) {
  clock = Date.now();
  const timer = setInterval(() => {
    clock = Date.now();
    onChange();
  }, 30_000);
  return () => clearInterval(timer);
}

/**
 * The current time, refreshed twice a minute. 0 while rendering on the server,
 * whose clock and locale would otherwise cause a hydration mismatch.
 */
export function useNow(): number {
  return useSyncExternalStore(
    subscribeClock,
    () => (clock ||= Date.now()),
    () => 0
  );
}
