import { expect, it } from "vitest";
import {
  folderUnread,
  inReadScope,
  readingStatus,
  type FolderCount,
  type ReadChange,
} from "./unread";

const message = {
  id: "one",
  accountId: "a",
  folder: "INBOX",
  kind: "inbox",
  read: false,
};
const inbox: FolderCount = ["a", "INBOX", 2, 1000];

it("applies one optimistic delta while stale flags are arriving, then uses the server snapshot", () => {
  const read: ReadChange = { id: message.id, message, read: true };
  expect(readingStatus(message, [read])).toBe(true);
  expect(folderUnread(inbox, "inbox", [read])).toBe(1);
  expect(readingStatus(message, [])).toBe(false); // Server rejected the write.
  expect(readingStatus({ ...message, read: true }, [])).toBe(true);
  expect(folderUnread(["a", "INBOX", 1, 1000], "inbox", [])).toBe(1);
  expect(folderUnread(["a", "INBOX", 0, 1000], "inbox", [read])).toBe(0);
  expect(folderUnread(inbox, "inbox", [{ ...read, read: false }])).toBe(3);
});

it("isolates folders and accounts and never adds labels into combined inbox", () => {
  expect(inReadScope({ accountId: "a", mailbox: "Inbox" }, message)).toBe(true);
  expect(inReadScope({ accountId: "b" }, message)).toBe(false);
  expect(inReadScope({}, { ...message, folder: "Label", kind: "other" })).toBe(
    false,
  );
  expect(folderUnread(inbox, "inbox", [{ scope: {} }])).toBe(0);
  expect(folderUnread(["a", "Label", 8, 1000], "other", [{ scope: {} }])).toBe(
    8,
  );
  expect(
    folderUnread(["b", "INBOX", 4, 1000], "inbox", [
      { scope: { accountId: "a" } },
    ]),
  ).toBe(4);
});
