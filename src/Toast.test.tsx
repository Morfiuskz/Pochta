// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Toast, { type NoticeKind } from "./Toast";
import { needsSignIn } from "./sync-status";

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const render = (kind: NoticeKind, id = 1) =>
  act(() =>
    root.render(
      <Toast
        key={id}
        id={id}
        text="Уведомление"
        kind={kind}
        onClose={onClose}
      />,
    ),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  onClose.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("pauses and resumes the remaining four seconds before fading", () => {
  render("success");
  const toast = host.querySelector(".toast")!;
  advance(1500);
  act(() =>
    toast.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
  );
  advance(6000);
  expect(toast.classList.contains("closing")).toBe(false);
  act(() => toast.dispatchEvent(new MouseEvent("mouseout", { bubbles: true })));
  advance(2499);
  expect(toast.classList.contains("closing")).toBe(false);
  advance(1);
  expect(toast.classList.contains("closing")).toBe(true);
  advance(275);
  expect(onClose).toHaveBeenCalledWith(1);
});

it("waits five seconds for information and cancels its fade when an error replaces it", () => {
  render("info");
  advance(4999);
  expect(host.querySelector(".closing")).toBeNull();
  advance(1);
  expect(host.querySelector(".closing")).not.toBeNull();
  render("error", 2);
  advance(10000);
  expect(onClose).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  act(() => host.querySelector("button")!.click());
  expect(host.querySelector(".closing")).not.toBeNull();
  advance(275);
  expect(onClose).toHaveBeenCalledExactlyOnceWith(2);
});

it("offers repeat login only for OAuth credentials errors", () => {
  expect(needsSignIn("oauth", "Требуется повторный вход в Google")).toBe(true);
  expect(needsSignIn("oauth", "Войдите в Яндекс снова")).toBe(true);
  expect(
    needsSignIn("oauth", "IMAP: сеть недоступна или сервер не отвечает"),
  ).toBe(false);
  expect(
    needsSignIn(
      "oauth",
      "Провайдер не выдал OAuth-токен. Проверьте сеть и повторите вход.",
    ),
  ).toBe(false);
  expect(
    needsSignIn("password", "Пароль не найден в системном хранилище."),
  ).toBe(false);
});
