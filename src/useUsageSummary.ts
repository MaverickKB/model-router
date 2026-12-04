import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import type { UsageSummary } from "./types";

// Usage totals live outside the revisioned configuration, so they are read
// on demand and refreshed while the view is open.
export function useUsageSummary(active: boolean) {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    try {
      const value = await api<UsageSummary>("/api/v1/usage/summary");
      setSummary(value);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    if (!active) return;
    void reload();
    const timer = window.setInterval(() => {
      void reload();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [active, reload]);
  return { summary, error, reload };
}
