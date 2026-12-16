import { useEffect, useState } from "react";

const preference = "pochta.holiday";

export function holidayEnabled(date: Date, choice: boolean | null) {
  return (
    choice ??
    (date.getMonth() === 11 || (date.getMonth() === 0 && date.getDate() <= 14))
  );
}

export function useHoliday() {
  const [choice, setChoice] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem(preference);
      return saved === "on" ? true : saved === "off" ? false : null;
    } catch {
      return null;
    }
  });
  const [today, setToday] = useState(() => new Date());
  const [visible, setVisible] = useState(
    () => !document.hidden && document.hasFocus(),
  );
  const enabled = holidayEnabled(today, choice);

  useEffect(() => {
    if (choice !== null) return;
    let timer: number;
    function refresh() {
      const now = new Date();
      setToday(now);
      const midnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
      );
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearTimeout(timer);
    };
  }, [choice]);

  useEffect(() => {
    if (!enabled) return;
    const update = () => setVisible(!document.hidden && document.hasFocus());
    update();
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [enabled]);

  function change(enabled: boolean) {
    setChoice(enabled);
    try {
      localStorage.setItem(preference, enabled ? "on" : "off");
    } catch {
      // Keep the selection for this session when storage is unavailable.
    }
  }

  return { enabled, visible, change };
}
