import { expect, it } from "vitest";
import { mailboxTree } from "./mailbox-tree";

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
