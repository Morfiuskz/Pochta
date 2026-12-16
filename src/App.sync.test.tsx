// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import App from "./App";
import { api } from "./api";
import { SYNC_INTERVAL } from "./sync-timing";

vi.mock("./api", () => ({ desktop: true, api: vi.fn(), errorText: String }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {} }));
vi.mock("./notifications", () => ({ notifyNewMail: async () => {} }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.2.2" }));

it("keeps cached mail visible and retries only the unavailable account", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const accounts = ["a", "b", "c"].map((id) => ({
    id,
    name: id,
    email: `${id}@example.test`,
    enabled: true,
    auth: { method: "oauth" },
    imap: { host: "imap.example.test" },
  }));
  let fail = true;
  const requests: string[] = [];
  vi.mocked(api).mockImplementation(async (cmd, args) => {
    switch (cmd) {
      case "list_accounts":
        return accounts;
      case "get_ui":
        return '{"accountId":"a","folder":"inbox"}';
      case "list_messages":
        return [
          {
            id: "cached",
            accountId: "a",
            kind: "inbox",
            subject: "Сохранённое письмо",
            sender: "Анна",
            snippet: "Текст из кэша",
            date: 1,
          },
        ];
      case "sync_account": {
        const id = String(args?.id);
        requests.push(id);
        if (id === "a" && fail) throw "Почтовый сервер недоступен";
        if (id === "c") throw "Требуется повторный вход в Google";
        return "Готово";
      }
      default:
        return cmd === "check_update" ? null : [];
    }
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const status = () => host.querySelector(".topbar-status")?.textContent;
  const controls = () => [...host.querySelectorAll(".account-refresh")];
  try {
    await act(async () => root.render(<App />));
    expect(status()).toBe("Нет подключения к интернету");
    expect(controls()[0].querySelector(".lucide-wifi-off")).toBeTruthy();
    expect(host.querySelector(".message-card")?.textContent).toContain(
      "Текст из кэша",
    );
    await act(async () => vi.advanceTimersByTimeAsync(SYNC_INTERVAL * 2));
    expect(requests).toEqual([]);

    online.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    expect(requests).toEqual(["a", "b", "c"]);
    expect(status()).toBe("Не все аккаунты обновлены");
    expect(controls()[0].getAttribute("title")).toContain(
      "Почтовый сервер недоступен",
    );
    expect(controls()[0].querySelector(".lucide-server-off")).toBeTruthy();
    expect(controls()[2].querySelector(".lucide-key-round")).toBeTruthy();
    expect(controls()[2].getAttribute("title")).toContain("Войти снова");

    await act(async () => vi.advanceTimersByTimeAsync(14_999));
    expect(requests).toHaveLength(3);
    fail = false;
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(requests).toEqual(["a", "b", "c", "a"]);
    expect(controls()[0].querySelector(".lucide-refresh-cw")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(SYNC_INTERVAL));
    expect(requests).toEqual(["a", "b", "c", "a", "a", "b"]);

    await act(async () =>
      host.querySelector<HTMLButtonElement>(".update-settings")!.click(),
    );
    const holiday = host.querySelector<HTMLButtonElement>(".holiday-switch")!;
    if (holiday.getAttribute("aria-checked") === "true") {
      await act(async () => holiday.click());
    }
    await act(async () => holiday.click());
    expect(
      [...host.querySelectorAll(".holiday-flakes")].map(
        (layer) => layer.parentElement?.className,
      ),
    ).toEqual(["sidebar", "topbar"]);
    expect(controls()[2].querySelector(".lucide-key-round")).toBeTruthy();
    await act(async () => holiday.click());
    expect(host.querySelector(".holiday-flakes")).toBeNull();
    expect(localStorage.getItem("pochta.holiday")).toBe("off");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.removeItem("pochta.holiday");
  }
});
