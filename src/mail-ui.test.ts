// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import {
  accountBadge,
  correspondent,
  dateLabel,
  recipientText,
  safeEmail,
  reply,
} from "./mail-ui";
import type { Message, Account } from "./types";
describe("Email isolation", () => {
  it("removes active content and every remote image by default", () => {
    const html = safeEmail(
      '<script>alert(1)</script><img src="https://tracker.test/x" onerror="alert(1)"><style>body{background:url(https://tracker.test)}</style><a href="javascript:alert(1)">link</a><iframe src="https://evil.test"></iframe><form action="https://evil.test"><input></form>',
    );
    expect(html).not.toContain("tracker.test");
    expect(html).not.toContain("evil.test");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<script>");
    expect(html).toContain("img-src 'none'");
    expect(html).toContain("html,body{background:#1b1e2a;color-scheme:dark}");
  });
  it("only allows opted-in http images without referrer", () => {
    const html = safeEmail(
      '<img src="https://images.test/photo"><img src="data:image/svg+xml,bad">',
      true,
    );
    expect(html).toContain("https://images.test/photo");
    expect(html).not.toContain("data:image");
    expect(html).toContain('referrerpolicy="no-referrer"');
  });
  it("keeps ordinary email formatting and rejects foreign markup", () => {
    const html = safeEmail(
      '<table><tr><td><strong>Письмо</strong></td></tr></table><svg><animate attributeName="href"></animate></svg>',
    );
    expect(html).toContain("<td><strong>Письмо</strong></td>");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("<animate");
  });
});
it("labels incoming mail by sender and outgoing mail and drafts by recipient", () => {
  const message = {
    sender: " Иван ",
    senderEmail: "ivan@example.org",
    recipient: { first: "Анна", others: 2 },
  };
  expect(correspondent({ ...message, kind: "inbox" })).toBe("Иван");
  expect(correspondent({ ...message, kind: "inbox", sender: "" })).toBe(
    "ivan@example.org",
  );
  expect(correspondent({ ...message, kind: "sent" })).toBe("Анна +2");
  expect(
    correspondent({
      ...message,
      kind: "drafts",
      recipient: { first: "a@example.org", others: 0 },
    }),
  ).toBe("a@example.org");
  expect(recipientText(null)).toBe("Получатель не указан");
});

it("shows the account address only in the combined view of enabled accounts", () => {
  const accounts = [
    { id: "a", email: "a@example.org", enabled: true },
    { id: "b", email: "b@example.org", enabled: true },
  ] as Account[];
  expect(accountBadge("", accounts, "b")).toBe("b@example.org");
  expect(accountBadge("a", accounts, "a")).toBeUndefined();
  expect(accountBadge("", accounts.slice(0, 1), "a")).toBeUndefined();
});

it("uses local time for today and the existing date format across midnight", () => {
  const now = new Date(2026, 11, 3, 14);
  const earlier = new Date(2026, 11, 2, 23, 59);
  expect(dateLabel(new Date(2026, 11, 3, 0, 5).getTime() / 1000, now)).toBe(
    "00:05",
  );
  expect(dateLabel(earlier.getTime() / 1000, now)).toBe(
    earlier.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }),
  );
});
it("reply-all respects Reply-To, removes own accounts and duplicates", () => {
  const m = {
    accountId: "a",
    replyTo: "Support <support@example.org>",
    senderEmail: "sender@example.org",
    sender: "Sender",
    to: "me@example.org, other@example.org",
    cc: "other@example.org, second@example.org, alt@example.org",
    subject: "Hello",
    text: "Original",
    date: 1,
    messageId: "<id@example.org>",
    references: "<old@example.org>",
  } as Message;
  const a = [
    { email: "me@example.org" },
    { email: "alt@example.org" },
  ] as Account[];
  const d = reply(m, a, true);
  expect(d.to).toBe("support@example.org, other@example.org");
  expect(d.cc).toBe("second@example.org");
  expect(d.subject).toBe("Re: Hello");
  expect(d.body).toContain("> Original");
  expect(d.references).toBe("<old@example.org> <id@example.org>");
});
