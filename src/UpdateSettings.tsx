import { useEffect, useId, useRef, useState } from "react";
import { Settings } from "lucide-react";

export default function UpdateSettings({
  automatic,
  onChange,
  holiday,
  onHolidayChange,
}: {
  automatic: boolean;
  onChange: (enabled: boolean) => void;
  holiday: boolean;
  onHolidayChange: (enabled: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    toggle.current?.focus();

    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !trigger.current?.contains(target) &&
        !panel.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="author-link update-settings"
        title="Настройки обновлений и оформления"
        aria-label="Настройки обновлений и оформления"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (open) trigger.current?.focus();
          setOpen(!open);
        }}
      >
        <Settings size={11} aria-hidden="true" />
      </button>
      {open && (
        <section
          ref={panel}
          id={id}
          role="dialog"
          aria-labelledby={`${id}-title`}
          className="update-popover"
        >
          <h2 id={`${id}-title`}>Обновления</h2>
          <button
            ref={toggle}
            type="button"
            role="switch"
            aria-checked={automatic}
            aria-describedby={`${id}-description`}
            className="update-switch"
            onClick={() => onChange(!automatic)}
          >
            Автоматически обновлять при запуске
            <span className="update-switch-track" aria-hidden="true" />
          </button>
          <p id={`${id}-description`}>
            Доступное обновление будет установлено при следующем запуске
            приложения
          </p>
          <button
            type="button"
            role="switch"
            aria-checked={holiday}
            className="update-switch holiday-switch"
            onClick={() => onHolidayChange(!holiday)}
          >
            Новогоднее оформление
            <span className="update-switch-track" aria-hidden="true" />
          </button>
        </section>
      )}
    </>
  );
}
