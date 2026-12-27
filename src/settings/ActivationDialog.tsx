import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, QrCode, Share2 } from "lucide-react";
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
  const [qr, setQr] = useState(false);
  const [shareError, setShareError] = useState(false);
  const address = new URL(link.url);
  const localOnly = ["localhost", "127.0.0.1", "[::1]"].includes(
    address.hostname,
  );
  async function share() {
    setShareError(false);
    try {
      await navigator.share({ title: "Model Router", url: link.url });
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError"))
        setShareError(true);
    }
  }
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
        {link.email && (
          <p
            className={
              link.email.error ? "link-delivery error" : "link-delivery saved"
            }
            role={link.email.error ? "alert" : "status"}
          >
            {link.email.error
              ? `${link.email.error} Share this same link manually if needed.`
              : `Mail server accepted the message for ${link.email.recipient}.`}
          </p>
        )}
        {!link.email && accountsEnabled && (
          <p className="hint">
            No email sent. Share this link directly with the recipient.
          </p>
        )}
        {localOnly && (
          <p className="hint">
            This address only works on this computer. Set a reachable router
            address in Email delivery before sharing with another device.
          </p>
        )}
        <div className="key-result">
          <p>
            Shown once. Expires in{" "}
            {purpose === "recover" ? "15 minutes" : "72 hours"}.
          </p>
          <code ref={code}>{link.url}</code>
          <div className="link-options">
            <button type="button" onClick={() => void copy()}>
              {copied ? <Check size={14} /> : <Copy size={14} />}{" "}
              {copied ? "Copied" : "Copy link"}
            </button>
            <button type="button" aria-expanded={qr} onClick={() => setQr(!qr)}>
              <QrCode size={15} />
              {qr ? "Hide QR code" : "Show QR code"}
            </button>
            {typeof navigator.share === "function" && (
              <button type="button" onClick={() => void share()}>
                <Share2 size={15} />
                Share
              </button>
            )}
          </div>
          {qr && (
            <div className="link-qr">
              <QRCodeSVG
                value={link.url}
                marginSize={4}
                size={260}
                title="Private account link"
              />
              <p>
                Scan privately with the recipient’s phone. Anyone with this code
                can open the link.
              </p>
            </div>
          )}
          {shareError && (
            <p role="alert">Sharing is unavailable. Copy the link instead.</p>
          )}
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
