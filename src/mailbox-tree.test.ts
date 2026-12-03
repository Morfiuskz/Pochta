import { expect, it } from "vitest";
import { mailboxSections, mailboxTree } from "./mailbox-tree";

it("uses the IMAP delimiter, preserves wire paths and leaves virtual parents unselectable", () => {
  const nested = {
    name: "&parent.|Покупки",
    displayName: "Личное.|Покупки",
    delimiter: "|",
    kind: "other",
  };
  const flat = {
    name: "A/B",
    displayName: "A/B",
    delimiter: null,
    kind: "other",
  };
  const [parent, leaf] = mailboxTree([nested, flat]);
  expect(parent.label).toBe("Личное.");
  expect(parent.mailbox).toBeUndefined();
  expect(parent.children[0].mailbox?.name).toBe(nested.name);
  expect(leaf.mailbox).toBe(flat);
});

it("shows one system link per selected wire mailbox and keeps distinct mailboxes", () => {
  const box = (name: string, kind = "other", displayName = name) => ({
    name,
    displayName,
    kind,
    delimiter: "/",
  });
  const { standard, custom } = mailboxSections([
    box("Inbox", "inbox"),
    box("INBOX", "inbox"),
    box("INBOX/Work"),
    box("&BCEEPwQwBDw-", "spam", "Спам"),
    box("Spam", "spam", "Спам"),
    box("Personal"),
    box("Personal/Спам"),
  ]);
  expect(standard.get("inbox")?.name).toBe("INBOX");
  expect(standard.get("spam")?.name).toBe("&BCEEPwQwBDw-");
  expect(custom.map(({ path }) => path)).toEqual([
    "INBOX/Work",
    "Spam",
    "Personal",
  ]);
  expect(custom[2].children[0].mailbox?.name).toBe("Personal/Спам");
});
