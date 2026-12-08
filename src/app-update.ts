import { useCallback, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { api, desktop, errorText } from "./api";

export type AvailableUpdate = {
  version: string;
  url: string;
  notes: string | null;
  installable: boolean;
};
const preference = "pochta.autoUpdate";
const offered = "pochta.offeredUpdate";
const attempted = "pochta.attemptedUpdate";

export function shouldInstallAtStartup(
  storage: Storage,
  current: string,
  candidate: AvailableUpdate,
  canInstall = true,
) {
  const attempt = `${current}:${candidate.version}`;
  try {
    const previous = storage.getItem(offered);
    storage.setItem(offered, attempt);
    if (
      !candidate.installable ||
      !canInstall ||
      previous !== attempt ||
      storage.getItem(preference) === "off" ||
      storage.getItem(attempted) === attempt
    )
      return false;
    storage.setItem(attempted, attempt);
    return true;
  } catch {
    return false; // A persistent attempt marker is required before an automatic restart.
  }
}

export function useAppUpdate() {
  const [current, setCurrent] = useState("");
  const [candidate, setCandidate] = useState<AvailableUpdate | null>(null);
  const [dialog, setDialog] = useState(false);
  const [progress, setProgress] = useState<[number, number | null] | null>(
    null,
  );
  const [error, setError] = useState("");
  const busy = useRef(false);
  const [automatic, setAutomatic] = useState(() => {
    try {
      return localStorage.getItem(preference) !== "off";
    } catch {
      return true;
    }
  });

  const install = useCallback(async (update: AvailableUpdate) => {
    if (busy.current || !update.installable) return;
    busy.current = true;
    setError("");
    setDialog(true);
    setProgress([0, null]);
    try {
      const progress = new Channel<[number, number | null]>(setProgress);
      await api("install_update", { version: update.version, progress });
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      busy.current = false;
      setProgress(null);
    }
  }, []);

  const start = useCallback(
    async (canInstall: () => boolean) => {
      if (!desktop) return;
      try {
        const version = await getVersion();
        setCurrent(version);
        const update = await api<AvailableUpdate | null>("check_update");
        setCandidate(update);
        if (
          update &&
          shouldInstallAtStartup(localStorage, version, update, canInstall())
        ) {
          await install(update);
        }
      } catch {
        // Update checks should stay silent if the server is unavailable.
      }
    },
    [install],
  );

  function changePreference(on: boolean) {
    try {
      localStorage.setItem(preference, on ? "on" : "off");
      setAutomatic(on);
    } catch (reason) {
      setError(errorText(reason));
    }
  }
  return {
    current,
    candidate,
    dialog,
    setDialog,
    progress,
    error,
    setError,
    busy,
    automatic,
    changePreference,
    start,
    install,
  };
}
