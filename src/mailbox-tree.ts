import type { Mailbox } from "./types";

export interface MailboxNode {
  path: string;
  label: string;
  mailbox?: Mailbox;
  children: MailboxNode[];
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
