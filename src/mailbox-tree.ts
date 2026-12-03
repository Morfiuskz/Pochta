import type { Mailbox } from "./types";

export interface MailboxNode {
  path: string;
  label: string;
  mailbox?: Mailbox;
  children: MailboxNode[];
}

export function mailboxSections(mailboxes: Mailbox[]) {
  const identity = (name: string) =>
    /^inbox$/i.test(name) ? "INBOX" : name;
  const unique = new Map<string, Mailbox>();
  for (const mailbox of mailboxes) {
    const key = identity(mailbox.name);
    if (!unique.has(key) || mailbox.name === "INBOX") unique.set(key, mailbox);
  }
  const standard = new Map<string, Mailbox>();
  for (const mailbox of unique.values()) {
    if (
      mailbox.kind !== "other" &&
      (!standard.has(mailbox.kind) || identity(mailbox.name) === "INBOX")
    ) {
      standard.set(mailbox.kind, mailbox);
    }
  }
  const paths = new Set(
    [...standard.values()].map((mailbox) => identity(mailbox.name)),
  );
  const prune = (nodes: MailboxNode[]): MailboxNode[] =>
    nodes.flatMap((node) => {
      const children = prune(node.children);
      return paths.has(identity(node.path))
        ? children
        : [{ ...node, children }];
    });
  return { standard, custom: prune(mailboxTree([...unique.values()])) };
}

export function mailboxTree(mailboxes: Mailbox[]): MailboxNode[] {
  const roots: MailboxNode[] = [];
  for (const mailbox of mailboxes) {
    const { name, displayName, delimiter } = mailbox;
    const paths = delimiter ? name.split(delimiter) : [name];
    const labels = delimiter ? displayName.split(delimiter) : [displayName];
    let children = roots;
    for (const [index, segment] of paths.entries()) {
      const path = paths.slice(0, index + 1).join(delimiter ?? "");
      let node = children.find((item) => item.path === path);
      if (!node) {
        node = { path, label: labels[index] || segment, children: [] };
        children.push(node);
      }
      if (index === paths.length - 1) node.mailbox = mailbox;
      children = node.children;
    }
  }
  return roots;
}
