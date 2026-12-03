// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import MessageHeader from "./MessageHeader";
import type { Message } from "./types";

it("shows compact details, expands inline, and resets when another message opens", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const message = {
    id: "one",
    subject: "Тема",
    sender: "Анна",
    senderEmail: "anna@example.org",
    to: "me@example.org",
    cc: "team@example.org",
    replyTo: "support@example.org",
    date: 1785706200,
  } as Message;
  const render = (item: Message) =>
    act(() =>
      root.render(
        <MessageHeader
          key={item.id}
          message={item}
          account="local@example.org"
          folder="Входящие"
        />,
      ),
    );
  const toggle = () => act(() => host.querySelector("button")!.click());
  try {
    render(message);
    expect(host.textContent).toContain("Анна");
    expect(host.textContent).toContain("me@example.org");
    expect(host.textContent).not.toContain("anna@example.org");
    expect(host.querySelector("time")?.textContent).toMatch(/\d{2}:\d{2}/);
    expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    toggle();
    expect(host.querySelector("button")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(host.querySelector("dl")?.hidden).toBe(false);
    for (const value of [
      "Анна <anna@example.org>",
      message.cc,
      message.replyTo,
      "local@example.org",
      "Входящие",
    ]) {
      expect(host.querySelector("dl")?.textContent).toContain(value);
    }
    toggle();
    expect(host.querySelector("dl")?.hidden).toBe(true);
    toggle();
    render({ ...message, id: "two", sender: "ANNA@example.org" });
    expect(host.querySelector("dl")?.hidden).toBe(true);
    toggle();
    expect(host.querySelector("dl dd")?.textContent).toBe("ANNA@example.org");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
