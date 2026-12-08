export type FolderCount = [
  accountId: string,
  mailbox: string,
  unread: number,
  total: number,
];
export type ReadScope = { accountId?: string; mailbox?: string };
type FolderMessage = { accountId: string; folder: string; kind: string };
export type ReadChange =
  { scope: ReadScope } | { id: string; message: FolderMessage; read: boolean };

const key = (mailbox: string) => (/^inbox$/i.test(mailbox) ? "INBOX" : mailbox);

export function inReadScope(scope: ReadScope, message: FolderMessage) {
  return scope.accountId
    ? scope.accountId === message.accountId &&
        (!scope.mailbox || key(scope.mailbox) === key(message.folder))
    : message.kind === "inbox";
}

export function readingStatus(
  message: FolderMessage & { id: string; read: boolean },
  changes: ReadChange[],
) {
  return changes.reduce(
    (read, change) =>
      "scope" in change
        ? read || inReadScope(change.scope, message)
        : change.id === message.id
          ? change.read
          : read,
    message.read,
  );
}

export function folderUnread(
  count: FolderCount | undefined,
  kind: string,
  changes: ReadChange[],
) {
  if (!count) return undefined;
  const [accountId, folder, unread] = count;
  let optimistic = unread;
  for (const change of changes) {
    if ("scope" in change) {
      if (inReadScope(change.scope, { accountId, folder, kind }))
        optimistic = 0;
    } else if (
      change.message.accountId === accountId &&
      key(change.message.folder) === key(folder)
    ) {
      optimistic += change.read ? -1 : 1;
    }
  }
  return Math.max(0, optimistic);
}
