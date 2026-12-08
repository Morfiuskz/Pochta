import { expect, it } from "vitest";
import { shouldInstallAtStartup, type AvailableUpdate } from "./app-update";

const candidate: AvailableUpdate = {
  version: "0.2.2",
  installable: true,
  url: "",
  notes: null,
};
function preferences() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  } as Storage;
}

it("offers the update first, installs next launch, and never repeats a failed automatic attempt", () => {
  const settings = preferences();
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate)).toBe(false);
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate)).toBe(true);
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate)).toBe(false);
});

it("respects the preference, missing signed packages and unavailable storage", () => {
  const settings = preferences();
  settings.setItem("pochta.autoUpdate", "off");
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate)).toBe(false);
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate)).toBe(false);
  settings.setItem("pochta.autoUpdate", "on");
  expect(
    shouldInstallAtStartup(settings, "0.2.1", {
      ...candidate,
      installable: false,
    }),
  ).toBe(false);
  expect(
    shouldInstallAtStartup(
      {
        getItem: () => null,
        setItem: () => {
          throw Error();
        },
      } as unknown as Storage,
      "0.2.1",
      candidate,
    ),
  ).toBe(false);
});

it("keeps offering an update if a mail operation prevents automatic installation", () => {
  const settings = preferences();
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate)).toBe(false);
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate, false)).toBe(
    false,
  );
  expect(shouldInstallAtStartup(settings, "0.2.1", candidate)).toBe(true);
});
