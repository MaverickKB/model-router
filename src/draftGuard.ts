import { useLayoutEffect } from "react";

const drafts = new Set<symbol>();

export function canLeave() {
  return (
    drafts.size === 0 ||
    window.confirm(
      "Leave this editor? Unsaved changes and any keys shown once will be lost.",
    )
  );
}

export function useDraftGuard(dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    const draft = Symbol();
    drafts.add(draft);
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => {
      drafts.delete(draft);
      window.removeEventListener("beforeunload", warn);
    };
  }, [dirty]);
}
