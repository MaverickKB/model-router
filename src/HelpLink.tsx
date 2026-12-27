import { CircleHelp } from "lucide-react";

export function HelpLink({
  guide,
  children = "Help",
}: {
  guide: "admin" | "portal" | "windows" | "mac";
  children?: string;
}) {
  return (
    <a
      className="help-link"
      href={`/assets/help/${guide}.html`}
      target="_blank"
      rel="noopener noreferrer"
      title="Open help in a new tab"
    >
      <CircleHelp size={16} aria-hidden="true" />
      {children}
    </a>
  );
}
