// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import App from "./App";
import { api } from "./api";
import type { Account, MessageDetail, Query } from "./types";

vi.mock("./api", () => ({ desktop: false, api: vi.fn(), errorText: String }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {} }));

it("loads a different folder while keeping optimistic counts until the write settles", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const account = {
    id: "a",
    name: "Работа",
    email: "a@example.test",
    enabled: true,
    imap: { host: "imap.example.test" },
  } as Account;
  const inbox: MessageDetail = {
    id: "m",
    accountId: "a",
    kind: "inbox",
    folder: "INBOX",
    subject: "Во входящих",
    sender: "Анна",
    senderEmail: "anna@example.test",
    date: 1,
    read: false,
    attachments: [],
    to: "",
    cc: "",
    replyTo: "",
    recipient: null,
    text: "Текст",
    uid: 1,
    uidValidity: 1,
    html: "",
    starred: false,
    messageId: "",
    references: "",
  };
  const sent = {
    ...inbox,
    id: "s",
    kind: "sent",
    folder: "Sent",
    subject: "Письмо в отправленных",
    read: true,
  };
  let finish: (result: string) => void = () => {};
  const write = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const invoke = vi.mocked(api);
  invoke.mockImplementation(async (cmd, args) => {
    switch (cmd) {
      case "list_accounts":
        return [account];
      case "list_mailboxes":
        return [
          {
            name: "INBOX",
            displayName: "INBOX",
            kind: "inbox",
            delimiter: "/",
          },
          { name: "Sent", displayName: "Sent", kind: "sent", delimiter: "/" },
        ];
      case "get_ui":
        return '{"accountId":"a","folder":"inbox","expandedAccounts":["a"]}';
      case "folder_counts":
        return [["a", "INBOX", inbox.read ? 0 : 1, 400]];
      case "list_drafts":
        return [];
      case "list_messages":
        return [(args?.query as Query).folder === "sent" ? sent : { ...inbox }];
      case "get_message":
        return { ...inbox };
      case "message_action":
        return write;
      default:
        return "Готово";
    }
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<App />));
    expect(
      host.querySelector(".account-select .unread-count")?.textContent,
    ).toBe("1");
    await act(async () =>
      host.querySelector<HTMLButtonElement>(".message-card")!.click(),
    );
    expect(host.querySelector(".account-select .unread-count")).toBeNull();
    const sentButton = [
      ...host.querySelectorAll<HTMLButtonElement>(".account-folders button"),
    ].find((button) => button.textContent === "Отправленные")!;
    await act(async () => sentButton.click());
    expect(host.querySelector(".message-card")?.textContent).toContain(
      sent.subject,
    );
    expect(host.querySelector(".account-select .unread-count")).toBeNull();
    inbox.read = true;
    await act(async () => finish("Готово"));
    expect(host.querySelector(".message-card")?.textContent).toContain(
      sent.subject,
    );
    expect(host.querySelector(".account-select .unread-count")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
