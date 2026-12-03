// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import MessageHeader from "./MessageHeader";
import type { MessageDetail } from "./types";

it("shows compact details, expands inline, and resets when another message opens", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const message = {
    id: "one",
    kind: "inbox",
    recipient: null,
    subject: "Тема",
    sender: "Анна",
    senderEmail: "anna@example.org",
    to: "me@example.org",
    cc: "team@example.org",
    replyTo: "support@example.org",
    date: 1785706200,
  } as MessageDetail;
  const render = (item: MessageDetail) =>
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
    expect(host.querySelector(".message-people small")?.textContent).toBe(
      "От кого: anna@example.org",
    );
    expect(host.textContent).not.toContain("me@example.org");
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
      message.to,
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
    expect(host.querySelector(".message-people small")).toBeNull();
    toggle();
    expect(host.querySelector("dl dd")?.textContent).toBe("ANNA@example.org");
    for (const kind of ["sent", "drafts"]) {
      render({
        ...message,
        id: kind,
        kind,
        recipient: { first: "Иван", email: "ivan@example.org", others: 1 },
      });
      expect(host.querySelector(".message-people strong")?.textContent).toBe(
        "Иван",
      );
      expect(host.querySelector(".message-people small")?.textContent).toBe(
        "Кому: ivan@example.org",
      );
    }
    render({
      ...message,
      kind: "drafts",
      recipient: {
        first: "ivan@example.org",
        email: "ivan@example.org",
        others: 0,
      },
    });
    expect(host.querySelector(".message-people strong")?.textContent).toBe(
      "ivan@example.org",
    );
    expect(host.querySelector(".message-people small")).toBeNull();
    render({ ...message, sender: "" });
    expect(host.querySelector(".message-people strong")?.textContent).toBe(
      "anna@example.org",
    );
    expect(host.querySelector(".message-people small")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
