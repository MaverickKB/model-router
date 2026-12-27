import { useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

export function CopyValue({ value, label }: { value: string; label: string }) {
  const text = useRef<HTMLElement>(null);
  const [status, setStatus] = useState<"idle" | "copied" | "manual">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      const selection = window.getSelection();
      if (selection && text.current) {
        const range = document.createRange();
        range.selectNodeContents(text.current);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setStatus("manual");
    }
  }
  return (
    <div className="transfer">
      <div className="copy-field">
        <code ref={text}>{value}</code>
        <button type="button" onClick={copy} aria-label={label}>
          {status === "copied" ? <Check size={15} /> : <Copy size={15} />}
          {status === "copied" ? "Copied" : "Copy"}
        </button>
      </div>
      {status === "manual" && (
        <p role="status">
          Automatic copy is unavailable. Copy the selected text with your
          device’s Copy command.
        </p>
      )}
    </div>
  );
}
