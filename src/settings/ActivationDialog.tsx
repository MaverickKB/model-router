import { Check, Copy } from "lucide-react";
import { useRef, useState } from "react";
import { Dialog } from "../components";
import type { ActivationLink } from "../types";

// The link carries its token in the URL fragment and is shown exactly once;
// the router keeps only a digest, so nothing here can be recovered later.
export function ActivationDialog({
  link,
  purpose,
  accountName,
  accountsEnabled,
  onClose,
}: {
  link: ActivationLink;
  purpose: "activate" | "reset" | "recover";
  accountName: string;
  accountsEnabled: boolean;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const code = useRef<HTMLElement>(null);
  // The Clipboard API exists only in secure contexts; a plain-http console on
  // a LAN address has none, and a rejected write must not read as success.
  async function copy() {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      setCopyFailed(false);
    } catch {
      setCopied(false);
      setCopyFailed(true);
      if (code.current) window.getSelection()?.selectAllChildren(code.current);
    }
  }
  return (
    <Dialog
      title={
        purpose === "activate"
          ? "Activation link"
          : purpose === "recover"
            ? "Account recovery link"
            : "Password-reset link"
      }
      onClose={onClose}
    >
      <div className="dialog-body">
        <p>
          Share this link privately with {accountName}. Completing the form
          {purpose === "activate"
            ? " sets their password and activates the account."
            : purpose === "recover"
              ? " replaces their password and removes the lost authenticator. They should set up a new one immediately."
              : " sets a new password and keeps two-step verification in place."}
        </p>
        <div className="key-result">
          <p>
            Shown once. Expires in{" "}
            {purpose === "recover" ? "15 minutes" : "72 hours"}.
          </p>
          <code ref={code}>{link.url}</code>
          <button type="button" onClick={() => void copy()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}{" "}
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
        {copyFailed && (
          <p className="error" role="alert">
            Copy is unavailable here. Select the link and copy it manually
            before pressing Done.
          </p>
        )}
        {!accountsEnabled && (
          <p className="hint" role="status">
            Enable user accounts before using this link.
          </p>
        )}
      </div>
      <footer>
        <button type="button" className="primary" onClick={onClose}>
          Done
        </button>
      </footer>
    </Dialog>
  );
}
