import { useEffect, useRef, useState } from "react";
import { Check, Info, Shield, X } from "lucide-react";

export type NoticeKind = "success" | "info" | "error";
const FADE_MS = 275;

export default function Toast({
  id,
  text,
  kind,
  onClose,
}: {
  id: number;
  text: string;
  kind: NoticeKind;
  onClose: (id: number) => void;
}) {
  const remaining = useRef(kind === "success" ? 4000 : 5000);
  const [hovered, setHovered] = useState(false);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (closing) {
      const timer = window.setTimeout(() => onClose(id), FADE_MS);
      return () => window.clearTimeout(timer);
    }
    if (hovered || kind === "error") return;
    const started = performance.now();
    const timer = window.setTimeout(() => setClosing(true), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(
        0,
        remaining.current - (performance.now() - started),
      );
    };
  }, [closing, hovered, id, kind, onClose]);

  const Icon = kind === "error" ? Shield : kind === "info" ? Info : Check;
  return (
    <div
      className={["toast", kind, closing && "closing"]
        .filter(Boolean)
        .join(" ")}
      role={kind === "error" ? "alert" : "status"}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ transitionDuration: `${FADE_MS}ms` }}
    >
      <Icon size={19} aria-hidden="true" />
      <span>{text}</span>
      <button
        className="icon-button"
        title="Закрыть уведомление"
        disabled={closing}
        onClick={() => setClosing(true)}
      >
        <X size={17} />
      </button>
    </div>
  );
}
