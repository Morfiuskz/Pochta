import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Channel } from "@tauri-apps/api/core";
import {
  Archive,
  ArrowDownToLine,
  ArrowUpDown,
  ArrowUpRight,
  CircleArrowUp,
  CircleAlert,
  KeyRound,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Folder,
  Inbox,
  LoaderCircle,
  Mail,
  MailOpen,
  MoreHorizontal,
  Paperclip,
  PenLine,
  Plus,
  RefreshCw,
  Reply,
  ReplyAll,
  Search,
  Send,
  ServerOff,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  WifiOff,
  X,
} from "lucide-react";
import type {
  Account,
  Compose,
  DraftSummary,
  MessageDetail,
  Summary,
  Mailbox,
} from "./types";
import { api, desktop, errorText } from "./api";
import {
  accountBadge,
  accountDisplayName,
  accountLabel,
  correspondent,
  dateLabel,
  recipientText,
  reply,
  safeEmail,
} from "./mail-ui";
import AccountModal from "./AccountModal";
import ComposeModal from "./ComposeModal";
import MessageHeader from "./MessageHeader";
import {
  columnLimits,
  DEFAULT_COLUMN_WIDTHS,
  fitColumnWidth,
  fitColumnWidths,
  type ColumnWidths,
  type ResizableColumn,
} from "./column-widths";
import CustomDropdown from "./CustomDropdown";
import { notifyNewMail } from "./notifications";
import { Modal } from "./Modal";
import { useAppUpdate } from "./app-update";
import UpdateSettings from "./UpdateSettings";
import { useHoliday } from "./holiday";
import "./holiday.css";
import Toast, { type NoticeKind } from "./Toast";
import {
  isTemporary,
  needsSignIn,
  syncIssue,
  syncMessages,
} from "./sync-status";
import {
  DEFAULT_TOPBAR_HEIGHT,
  MAX_TOPBAR_HEIGHT,
  MIN_TOPBAR_HEIGHT,
  fitTopbarHeight,
} from "./topbar-height";
import {
  JUST_UPDATED,
  SYNC_INTERVAL,
  retryAt,
  startAutoSync,
  syncLabel,
  type SyncJob,
  type SyncProgress,
} from "./sync-timing";
import { mailboxSections, type MailboxNode } from "./mailbox-tree";
import {
  folderUnread,
  inReadScope,
  readingStatus,
  type FolderCount,
  type ReadChange,
  type ReadScope,
} from "./unread";
const navigation = [
  ["inbox", "Входящие", Inbox],
  ["starred", "Помеченные", Star],
  ["sent", "Отправленные", Send],
  ["drafts", "Черновики", FileText],
  ["spam", "Спам", Shield],
  ["trash", "Корзина", Trash2],
  ["archive", "Архив", Archive],
] as const;

function FolderBranch({
  nodes,
  selected,
  onSelect,
  count,
  onMenu,
  depth = 0,
}: {
  nodes: MailboxNode[];
  selected: string;
  onSelect: (mailbox: Mailbox) => void;
  count: (mailbox: Mailbox) => number | undefined;
  onMenu: (event: React.MouseEvent, mailbox: Mailbox) => void;
  depth?: number;
}) {
  return nodes.map((node) => (
    <div key={node.path}>
      {node.mailbox ? (
        <button
          className={`nav-item ${selected === node.path ? "active" : ""}`}
          aria-current={selected === node.path ? "page" : undefined}
          style={{ paddingInlineStart: 12 + Math.min(depth, 5) * 10 }}
          title={node.mailbox.displayName}
          onContextMenu={(event) => node.mailbox && onMenu(event, node.mailbox)}
          onClick={() => {
            if (node.mailbox) onSelect(node.mailbox);
          }}
        >
          <Folder size={15} />
          <span>
            {depth === 0 &&
            (node.mailbox.kind !== "other" ||
              navigation.some(([, label]) => label === node.label))
              ? `${node.label} (IMAP)`
              : node.label}
          </span>
          <UnreadBadge count={count(node.mailbox)} />
        </button>
      ) : (
        <div
          className="folder-group"
          style={{ paddingInlineStart: 12 + Math.min(depth, 5) * 10 }}
          title={node.label}
        >
          <Folder size={15} />
          <span>{node.label}</span>
        </div>
      )}
      <FolderBranch
        nodes={node.children}
        selected={selected}
        onSelect={onSelect}
        count={count}
        onMenu={onMenu}
        depth={depth + 1}
      />
    </div>
  ));
}
function UnreadBadge({ count }: { count?: number }) {
  return count ? (
    <small
      className="unread-count"
      title={String(count)}
      aria-label={String(count)}
    >
      {count > 999 ? "999+" : count}
    </small>
  ) : null;
}

type ReadTarget = { scope: ReadScope; label: string; count?: number };
type MessageSort = "newest" | "oldest" | "sender-asc" | "sender-desc";
const MESSAGE_SORT_OPTIONS: ReadonlyArray<{
  value: MessageSort;
  label: string;
}> = [
  { value: "newest", label: "Новые сначала" },
  { value: "oldest", label: "Старые сначала" },
  { value: "sender-asc", label: "Участник А–Я" },
  { value: "sender-desc", label: "Участник Я–А" },
];
const COLUMN_WIDTHS_KEY = "pochta.columnWidths";
const TOPBAR_HEIGHT_KEY = "pochta.topbarHeight";
const storedColumnWidths = () => {
  try {
    const stored = JSON.parse(
      localStorage.getItem(COLUMN_WIDTHS_KEY) || "null",
    ) as Partial<ColumnWidths> | null;
    if (
      stored &&
      Number.isFinite(stored.sidebar) &&
      Number.isFinite(stored.messageList)
    ) {
      return {
        sidebar: stored.sidebar as number,
        messageList: stored.messageList as number,
      };
    }
  } catch {
    // Ignore damaged local UI preferences.
  }
  return DEFAULT_COLUMN_WIDTHS;
};
const senderCollator = new Intl.Collator(["ru", "en"], {
  sensitivity: "base",
  numeric: true,
});
const initials = (s: string) =>
  s
    .split(/[\s@.]+/)
    .slice(0, 2)
    .map((x) => x[0])
    .join("")
    .toUpperCase();
function HolidayFlakes() {
  return (
    <span className="holiday-flakes" aria-hidden="true">
      {Array.from({ length: 8 }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

export default function App() {
  const holiday = useHoliday();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const updates = useAppUpdate();
  const { current: version, candidate: update, start: checkAtStartup, busy: updating } = updates;
  const [messages, setMessages] = useState<Summary[]>([]);
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [counts, setCounts] = useState<FolderCount[]>([]);
  const countsByAccount = useMemo(() => {
    const index = new Map<string, Map<string, FolderCount>>();
    for (const count of counts) {
      const [account, name] = count;
      if (!index.has(account)) index.set(account, new Map());
      const entries = index.get(account)!;
      const key = /^inbox$/i.test(name) ? "INBOX" : name;
      if (!entries.has(key) || name === key) entries.set(key, count);
    }
    return index;
  }, [counts]);
  const [readChanges, setReadChanges] = useState<ReadChange[]>([]);
  const pendingReads = useRef<ReadChange[]>([]);
  const readInFlight = useRef(0);
  const readEpoch = useRef(0);
  const [folderMenu, setFolderMenu] = useState<
    (ReadTarget & { x: number; y: number }) | null
  >(null);
  const [confirmRead, setConfirmRead] = useState<ReadTarget | null>(null);
  const [accountId, setAccountId] = useState("");
  const multipleAccounts =
    accounts.filter((account) => account.enabled).length > 1;
  const combined = !accountId && multipleAccounts;
  const [folder, setFolder] = useState("inbox");
  const [mailbox, setMailbox] = useState("");
  const [catalog, setCatalog] = useState<Record<string, Mailbox[]>>({});
  const [expandedAccounts, setExpandedAccounts] = useState<string[]>([]);
  const sections = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(catalog).map(([id, mailboxes]) => [
          id,
          mailboxSections(mailboxes),
        ]),
      ),
    [catalog],
  );
  const mailboxes = catalog[accountId];
  const standardMailbox = sections[accountId]?.standard.get(folder);
  const queryMailbox = mailbox || standardMailbox?.name || "";
  const [reauthorizing, setReauthorizing] = useState("");
  const [filter, setFilter] = useState("all");
  const [messageSort, setMessageSort] = useState<MessageSort>("newest");
  const [preferredWidths, setPreferredWidths] =
    useState<ColumnWidths>(storedColumnWidths);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const columnWidths = fitColumnWidths(preferredWidths, windowWidth);
  const [topbarHeight, setTopbarHeight] = useState(() => {
    try {
      return fitTopbarHeight(
        JSON.parse(localStorage.getItem(TOPBAR_HEIGHT_KEY) ?? "null"),
      );
    } catch {
      return DEFAULT_TOPBAR_HEIGHT;
    }
  });
  const [activeResizer, setActiveResizer] = useState<
    ResizableColumn | "topbar" | null
  >(null);
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [selectedMessage, setSelected] = useState<MessageDetail | null>(null);
  const selected = selectedMessage && {
    ...selectedMessage,
    read: readingStatus(selectedMessage, readChanges),
  };
  const [selectedId, setSelectedId] = useState("");
  const [accountModal, setAccountModal] = useState<Account | "new" | null>(
    null,
  );
  const [compose, setCompose] = useState<Compose | null>(null);
  const [menu, setMenu] = useState("");
  const [menuAnchor, setMenuAnchor] = useState({ left: 0, top: 0 });
  const [rename, setRename] = useState<Account | null>(null);
  const [newName, setNewName] = useState("");
  const [remove, setRemove] = useState<Account | null>(null);
  const [notices, setNotices] = useState<
    { id: number; text: string; kind: NoticeKind }[]
  >([]);
  const notice = notices[0];
  const noticeId = useRef(0);
  const activeSyncs = useRef(new Set<string>());
  const [syncingIds, setSyncingIds] = useState<ReadonlySet<string>>(new Set());
  const syncing = syncingIds.size > 0;
  const [syncErrors, setSyncErrors] = useState<Record<string, string>>({});
  const [syncJobs, setSyncJobs] = useState<Record<string, SyncJob>>({});
  const [folderPending, setFolderPending] = useState(false);
  const folderAttempts = useRef(new Map<string, number>());
  const poll = useRef<ReturnType<typeof startAutoSync> | null>(null);
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  const retries = useRef(
    new Map<string, { at: number; failures: number; mailbox?: string }>(),
  );
  const pollRun = useRef<(regular: boolean, reconnect: boolean) => boolean>(
    () => false,
  );
  const nextRetry = useRef(() => Infinity);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  const [lastSync, setLastSync] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem("pochta.lastSuccessfulSync"));
      return Number.isFinite(saved) && saved > 0 && saved <= Date.now()
        ? saved
        : null;
    } catch {
      return null;
    }
  });
  const [statusNow, setStatusNow] = useState(Date.now);
  useEffect(() => {
    if (lastSync === null) return;
    try {
      localStorage.setItem("pochta.lastSuccessfulSync", String(lastSync));
    } catch {
      // The current session still shows the last successful sync.
    }
    const update = () => setStatusNow(Date.now());
    const now = Date.now();
    const midnight = new Date(now);
    midnight.setHours(24, 0, 0, 0);
    const deadline =
      now < lastSync + JUST_UPDATED
        ? lastSync + JUST_UPDATED
        : midnight.getTime();
    const timer = window.setTimeout(update, deadline - now);
    window.addEventListener("focus", update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", update);
    };
  }, [lastSync, statusNow]);
  const [acting, setActing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [images, setImages] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const init = useRef(false);
  const canAutoInstall = useRef(true);
  canAutoInstall.current = !(
    compose ||
    accountModal ||
    reauthorizing ||
    acting ||
    confirmRead ||
    rename ||
    remove
  );
  const request = useRef(0);
  const viewerRequest = useRef(0);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    if (activeResizer === "sidebar" || activeResizer === "messageList") return;
    try {
      localStorage.setItem(COLUMN_WIDTHS_KEY, JSON.stringify(preferredWidths));
    } catch {
      // Resizing still works when local preferences are unavailable.
    }
  }, [preferredWidths, activeResizer]);
  useEffect(() => {
    try {
      localStorage.setItem(TOPBAR_HEIGHT_KEY, JSON.stringify(topbarHeight));
    } catch {
      // The current session still retains the chosen height.
    }
  }, [topbarHeight]);
  useEffect(() => {
    const fitToWindow = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", fitToWindow);
    return () => window.removeEventListener("resize", fitToWindow);
  }, []);
  const notify = useCallback((text: string, kind: NoticeKind = "info") => {
    const entry = { id: ++noticeId.current, text, kind };
    setNotices((current) =>
      current.some((item) => item.text === text && item.kind === kind)
        ? current
        : [...current, entry],
    );
  }, []);
  const closeNotice = useCallback(
    (id: number) =>
      setNotices((current) => current.filter((item) => item.id !== id)),
    [],
  );
  const startResize = (
    target: ResizableColumn | "topbar",
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (event.button !== 0 || activeResizer !== null) return;
    event.preventDefault();
    const { pointerId, currentTarget } = event;
    currentTarget.setPointerCapture(pointerId);
    const vertical = target === "topbar";
    const start = vertical ? event.clientY : event.clientX;
    const resizeClass = vertical ? "resizing-topbar" : "resizing-columns";
    setActiveResizer(target);
    document.body.classList.add(resizeClass);
    let frame = 0;
    let latest: PointerEvent | undefined;
    const apply = () => {
      frame = 0;
      if (!latest) return;
      if (vertical) {
        setTopbarHeight(fitTopbarHeight(topbarHeight + latest.clientY - start));
        return;
      }
      const delta = latest.clientX - start;
      setPreferredWidths((current) => ({
        ...current,
        [target]: fitColumnWidth(
          target,
          columnWidths[target] + delta,
          columnWidths,
          window.innerWidth,
        ),
      }));
    };
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      latest = moveEvent;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const stop = (endEvent: Event) => {
      if ("pointerId" in endEvent && endEvent.pointerId !== pointerId) return;
      if (frame) cancelAnimationFrame(frame);
      if (endEvent instanceof PointerEvent && endEvent.type === "pointerup") {
        const position = vertical ? endEvent.clientY : endEvent.clientX;
        if (latest || position !== start) latest = endEvent;
      }
      if (latest) apply();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("blur", stop);
      currentTarget.removeEventListener("lostpointercapture", stop);
      if (currentTarget.hasPointerCapture(pointerId))
        currentTarget.releasePointerCapture(pointerId);
      document.body.classList.remove(resizeClass);
      setActiveResizer(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    window.addEventListener("blur", stop);
    currentTarget.addEventListener("lostpointercapture", stop);
  };
  function columnResizer(column: ResizableColumn, label: string) {
    const { min, max } = columnLimits(column, columnWidths, windowWidth);
    const reset = () =>
      setPreferredWidths((current) => ({
        ...current,
        [column]: DEFAULT_COLUMN_WIDTHS[column],
      }));
    return (
      <div
        className={`column-resizer ${activeResizer === column ? "active" : ""}`}
        role="separator"
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={columnWidths[column]}
        tabIndex={0}
        title="Перетащите для изменения ширины · Двойной щелчок — сброс"
        onPointerDown={(event) => startResize(column, event)}
        onDoubleClick={reset}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const value =
            columnWidths[column] + (event.key === "ArrowRight" ? 8 : -8);
          setPreferredWidths((current) => ({
            ...current,
            [column]: fitColumnWidth(column, value, columnWidths, windowWidth),
          }));
        }}
      />
    );
  }
  const loadAccounts = useCallback(async () => {
    const a = await api<Account[]>("list_accounts");
    setAccounts(a);
    for (const id of retries.current.keys()) {
      if (!a.some((account) => account.id === id && account.enabled))
        retries.current.delete(id);
    }
    setSyncErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([id]) =>
          a.some((account) => account.id === id),
        ),
      ),
    );
    return a;
  }, []);
  const load = useCallback(
    async (settle?: number) => {
      const refreshCounts = settle !== undefined || !pendingReads.current.length;
      const n = ++request.current;
      const activeMessage = selectedRef.current?.id;
      const [ms, ds, cs, full] = await Promise.all([
        accountId || combined
          ? api<Summary[]>("list_messages", {
              query: {
                accountId,
                folder,
                mailbox: queryMailbox,
                filter,
                search: query,
              },
            })
          : Promise.resolve([]),
        api<DraftSummary[]>("list_drafts"),
        refreshCounts ? api<FolderCount[]>("folder_counts") : null,
        settle !== undefined && activeMessage
          ? api<MessageDetail>("get_message", { id: activeMessage }).catch(
              () => null,
            )
          : null,
      ]);
      if (
        n === request.current &&
        (settle === undefined || settle === readEpoch.current)
      ) {
        setMessages(ms);
        setDrafts(ds);
        if (cs) setCounts(cs);
        if (settle !== undefined) {
          if (full && selectedRef.current?.id === full.id) setSelected(full);
          pendingReads.current = [];
          setReadChanges([]);
        }
        return true;
      }
      return false;
    },
    [accountId, combined, folder, queryMailbox, filter, query],
  );
  useEffect(() => {
    let current = true;
    void Promise.all(
      accounts.map(async (a) => {
        try {
          const items = await api<Mailbox[]>("list_mailboxes", {
            accountId: a.id,
          });
          if (current)
            setCatalog((previous) => ({ ...previous, [a.id]: items }));
        } catch (e) {
          if (current) notify(errorText(e), "error");
        }
      }),
    );
    return () => {
      current = false;
    };
  }, [accounts, syncing, notify]);
  const loadRef = useRef(load);
  loadRef.current = load;
  const sync = useCallback(
    async (
      items: Account[],
      target?: string | ((account: Account) => string | undefined),
      background = false,
      systemNotification = false,
      recovering = false,
    ) => {
      if (updating.current) return;
      const idle = activeSyncs.current.size === 0;
      const pending = items.filter(
        (account) => account.enabled && !activeSyncs.current.has(account.id),
      );
      if (!pending.length) return;
      const mailboxFor = (account: Account) =>
        typeof target === "function" ? target(account) : target;
      if (navigator.onLine === false) {
        for (const account of pending) {
          if (!retries.current.has(account.id)) {
            retries.current.set(account.id, {
              at: Date.now(),
              failures: 0,
              mailbox: mailboxFor(account),
            });
          }
        }
        setOnline(false);
        return;
      }
      for (const account of pending) activeSyncs.current.add(account.id);
      setSyncingIds(new Set(activeSyncs.current));
      setSyncJobs((current) => ({
        ...(idle ? {} : current),
        ...Object.fromEntries(
          pending.map(({ id }) => [
            id,
            { recovering: recovering || retries.current.has(id) },
          ]),
        ),
      }));
      for (const account of pending) {
        const targetMailbox = mailboxFor(account);
        const cacheKey = JSON.stringify([account.id, targetMailbox || ""]);
        if (targetMailbox) folderAttempts.current.set(cacheKey, Date.now());
        try {
          const onProgress = new Channel<SyncProgress>((progress) => {
            setSyncJobs((current) => ({
              ...current,
              [account.id]: { ...current[account.id], progress },
            }));
            void loadRef.current().catch((e) => {
              if (!background) notify(errorText(e), "error");
            });
          });
          const result = await api<string>("sync_account", {
            id: account.id,
            onProgress,
            mailbox: targetMailbox ?? null,
          });
          if (systemNotification) {
            const count = Number(result.match(/(\d+)$/)?.[1] || 0);
            void notifyNewMail(accountDisplayName(account), count).catch(
              () => {},
            );
          }
          const finished = Date.now();
          retries.current.delete(account.id);
          folderAttempts.current.set(cacheKey, finished);
          setLastSync(finished);
          setStatusNow(finished);
          setSyncJobs((current) => ({
            ...current,
            [account.id]: { ...current[account.id], outcome: "success" },
          }));
          setSyncErrors((current) =>
            Object.fromEntries(
              Object.entries(current).filter(([id]) => id !== account.id),
            ),
          );
        } catch (e) {
          const error = errorText(e);
          if (isTemporary(syncIssue(account.auth?.method, error))) {
            const failures =
              (retries.current.get(account.id)?.failures ?? 0) + 1;
            retries.current.set(account.id, {
              at: retryAt(failures, Date.now()),
              failures,
              mailbox: targetMailbox,
            });
          } else {
            retries.current.delete(account.id);
          }
          setSyncJobs((current) => ({
            ...current,
            [account.id]: { ...current[account.id], outcome: "error" },
          }));
          setSyncErrors((current) => ({
            ...current,
            [account.id]: error,
          }));
        } finally {
          activeSyncs.current.delete(account.id);
          setSyncingIds(new Set(activeSyncs.current));
        }
      }
      const current = selectedRef.current;
      if (
        !background &&
        current &&
        pending.some((account) => account.id === current.accountId) &&
        !activeSyncs.current.has(current.accountId)
      ) {
        const token = viewerRequest.current;
        try {
          const refreshed = await api<MessageDetail>("get_message", {
            id: current.id,
          });
          if (token === viewerRequest.current) setSelected(refreshed);
        } catch {
          if (token === viewerRequest.current) {
            setSelected(null);
            setSelectedId("");
          }
        }
      }
    },
    [notify, updating],
  );
  nextRetry.current = () =>
    Math.min(
      Infinity,
      ...accounts
        .filter(
          (a) =>
            a.enabled &&
            a.id !== reauthorizing &&
            !activeSyncs.current.has(a.id),
        )
        .map((a) => retries.current.get(a.id)?.at ?? Infinity),
    );
  pollRun.current = (regular, reconnect) => {
    if (updating.current) return false;
    const eligible = accounts.filter((account) => {
      if (
        !account.enabled ||
        account.id === reauthorizing ||
        activeSyncs.current.has(account.id)
      )
        return false;
      const issue = syncIssue(
        account.auth?.method,
        syncErrors[account.id] || "",
      );
      if (issue === "auth" || issue === "tls") return false;
      const retry = retries.current.get(account.id);
      return reconnect || (retry ? retry.at <= Date.now() : regular);
    });
    void sync(
      eligible,
      (account) => {
        const retry = retries.current.get(account.id);
        return retry
          ? retry.mailbox
          : sections[account.id]?.standard.get("inbox")?.name || "INBOX";
      },
      true,
      true,
      reconnect,
    );
    return true;
  };
  useEffect(() => {
    if (!desktop || !initialized) return;
    const scheduler = startAutoSync(
      (regular, reconnect) => pollRun.current(regular, reconnect),
      () => nextRetry.current(),
    );
    poll.current = scheduler;
    return () => {
      scheduler.stop();
      poll.current = null;
    };
  }, [initialized]);
  useEffect(() => {
    poll.current?.check();
  }, [syncingIds, reauthorizing, syncErrors, accounts]);
  useEffect(() => {
    if (!folderPending || !online) return;
    const account = accounts.find((a) => a.id === accountId && a.enabled);
    if (!account || folder === "starred") {
      setFolderPending(false);
      return;
    }
    if (activeSyncs.current.has(accountId) || reauthorizing === accountId)
      return;
    const target = queryMailbox || (folder === "inbox" ? "INBOX" : "");
    if (!target && !mailboxes) return;
    setFolderPending(false);
    if (
      !target ||
      ["auth", "tls"].includes(
        syncIssue(account.auth?.method, syncErrors[accountId] || ""),
      ) ||
      (retries.current.get(accountId)?.at ?? 0) > Date.now()
    )
      return;
    const lastFull =
      folderAttempts.current.get(JSON.stringify([accountId, ""])) ?? 0;
    const lastFolder =
      folderAttempts.current.get(JSON.stringify([accountId, target])) ?? 0;
    if (Date.now() - Math.max(lastFull, lastFolder) >= SYNC_INTERVAL)
      void sync([account], target, true);
  }, [
    folderPending,
    online,
    accounts,
    accountId,
    folder,
    queryMailbox,
    mailboxes,
    syncingIds,
    reauthorizing,
    syncErrors,
    sync,
  ]);
  useEffect(() => {
    if (init.current) return;
    init.current = true;
    void checkAtStartup(
      () => canAutoInstall.current && !pendingReads.current.length,
    );
    void (async () => {
      try {
        const [a, stored] = await Promise.all([
          loadAccounts(),
          api<string>("get_ui"),
        ]);
        const ui = JSON.parse(stored);
        const remembered = a.find((x) => x.id === ui.accountId && x.enabled);
        const first = remembered || a.find((x) => x.enabled);
        setAccountId(
          ui.accountId === "" &&
            a.filter((account) => account.enabled).length > 1
            ? ""
            : first?.id || "",
        );
        const expanded = Array.isArray(ui.expandedAccounts)
          ? a.filter((x) => ui.expandedAccounts.includes(x.id)).map((x) => x.id)
          : first
            ? [first.id]
            : [];
        setExpandedAccounts(expanded);
        if (remembered) {
          if (navigation.some(([id]) => id === ui.folder)) setFolder(ui.folder);
          if (typeof ui.mailbox === "string" && ui.mailbox) {
            setFolder("other");
            setMailbox(ui.mailbox);
          }
        }
        setInitialized(true);
        await sync(a, undefined, true);
      } catch (e) {
        notify(errorText(e), "error");
        setInitialized(true);
      }
    })();
  }, [loadAccounts, sync, notify, checkAtStartup]);
  useEffect(() => {
    if (!initialized) return;
    const enabled = accounts.filter((a) => a.enabled);
    const missingAccount =
      !combined && !enabled.some((a) => a.id === accountId);
    const missingMailbox =
      mailbox && mailboxes && !mailboxes.some((m) => m.name === mailbox);
    if (!missingAccount && !missingMailbox) return;
    const fallback = enabled[0]?.id || "";
    if (!accountId && !fallback) return;
    setAccountId(fallback);
    setFolder("inbox");
    setMailbox("");
    setFilter("all");
    viewerRequest.current++;
    setSelected(null);
    setSelectedId("");
    setLoading(false);
    if (fallback)
      setExpandedAccounts((ids) =>
        ids.includes(fallback) ? ids : [...ids, fallback],
      );
  }, [initialized, accounts, accountId, combined, mailbox, mailboxes]);
  useEffect(() => {
    const id = setTimeout(() => setQuery(search), 200);
    return () => clearTimeout(id);
  }, [search]);
  useEffect(() => {
    if (!initialized) return;
    void load().catch((e) => notify(errorText(e), "error"));
  }, [initialized, load, syncing, notify]);
  useEffect(() => {
    if (initialized)
      void api("save_ui", {
        value: JSON.stringify({ accountId, folder, mailbox, expandedAccounts }),
      }).catch((e) => notify(errorText(e), "error"));
  }, [accountId, folder, mailbox, expandedAccounts, initialized, notify]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        searchRef.current?.focus();
      }
      if (e.key === "Escape") {
        setMenu("");
        setFolderMenu(null);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    setImages(false);
  }, [selectedId]);
  const html = useMemo(
    () => (selected?.html ? safeEmail(selected.html, images) : ""),
    [selected?.html, images],
  );
  async function choose(m: Summary) {
    const token = ++viewerRequest.current;
    setSelectedId(m.id);
    setLoading(true);
    setSelected(null);
    if (!readingStatus(m, pendingReads.current)) changeRead(m, true);
    try {
      const full = await api<MessageDetail>("get_message", { id: m.id });
      if (token !== viewerRequest.current) return;
      setSelected(full);
    } catch (e) {
      notify(errorText(e), "error");
    } finally {
      if (token === viewerRequest.current) setLoading(false);
    }
  }
  async function runRead(change: ReadChange, write: () => Promise<string[]>) {
    request.current++;
    readEpoch.current++;
    pendingReads.current = [...pendingReads.current, change];
    setReadChanges(pendingReads.current);
    readInFlight.current++;
    try {
      const errors = await write();
      if (errors.length)
        notify(
          "Не удалось отметить часть писем: " + errors.join(" · "),
          "error",
        );
    } catch (error) {
      notify(errorText(error), "error");
    } finally {
      if (--readInFlight.current === 0) {
        const epoch = readEpoch.current;
        try {
          // Publish fresh counts and drop the overlay together, never apply the delta to confirmed counts.
          while (
            epoch === readEpoch.current &&
            !(await loadRef.current(epoch))
          ) {
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            );
          }
        } catch (error) {
          if (epoch === readEpoch.current) {
            pendingReads.current = [];
            setReadChanges([]);
          }
          notify(errorText(error), "error");
        }
      }
    }
  }
  function changeRead(message: Summary | MessageDetail, read: boolean) {
    if (
      pendingReads.current.some((change) =>
        "scope" in change
          ? inReadScope(change.scope, message)
          : change.id === message.id,
      )
    )
      return;
    void runRead({ id: message.id, message, read }, async () => {
      await api("message_action", {
        id: message.id,
        action: read ? "read" : "unread",
      });
      return [];
    });
  }
  function openFolderMenu(event: React.MouseEvent, target: ReadTarget) {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu("");
    setFolderMenu({
      ...target,
      x: Math.max(
        8,
        Math.min(event.clientX || rect.left, window.innerWidth - 268),
      ),
      y: Math.max(
        8,
        Math.min(event.clientY || rect.bottom, window.innerHeight - 62),
      ),
    });
  }
  function resetViewer() {
    viewerRequest.current++;
    setSelected(null);
    setSelectedId("");
    setLoading(false);
  }
  async function loginAgain(a: Account) {
    if (a.auth?.method !== "oauth" || reauthorizing) return;
    setMenu("");
    setReauthorizing(a.id);
    try {
      const saved = await api<Account>("connect_oauth", {
        account: a,
        provider: a.auth.provider,
      });
      await loadAccounts();
      setSyncErrors((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([id]) => id !== a.id),
        ),
      );
      await sync([saved]);
      await loadRef.current();
    } catch (e) {
      notify(errorText(e), "error");
    } finally {
      setReauthorizing("");
    }
  }
  function navigate(id: string, f: string, path = "") {
    if (accountId !== id || folder !== f || mailbox !== path) {
      request.current++;
      setMessages([]);
      setFolderPending(true);
    }
    setAccountId(id);
    setMailbox(path);
    setFolder(f);
    setFilter("all");
    resetViewer();
  }
  async function action(kind: string) {
    if (!selected || acting) return;
    if (kind === "read" || kind === "unread") {
      changeRead(selected, kind === "read");
      return;
    }
    setActing(true);
    const token = viewerRequest.current;
    try {
      await api("message_action", { id: selected.id, action: kind });
      if (kind === "delete") {
        if (token === viewerRequest.current) resetViewer();
        notify("Письмо перемещено в корзину", "success");
        void sync(accounts.filter((a) => a.id === selected.accountId));
      } else {
        const updated = await api<MessageDetail>("get_message", {
          id: selected.id,
        });
        if (token === viewerRequest.current) setSelected(updated);
      }
      await loadRef.current();
    } catch (e) {
      notify(errorText(e), "error");
    } finally {
      setActing(false);
    }
  }
  async function accountAction(a: Account, action: string, value?: string) {
    setMenu("");
    try {
      await api("account_action", { id: a.id, action, value });
      const updated = await loadAccounts();
      if (
        (accountId === a.id || selectedRef.current?.accountId === a.id) &&
        !updated.some((v) => v.id === a.id && v.enabled)
      ) {
        setAccountId("");
        setMailbox("");
        resetViewer();
      }
      await loadRef.current();
      setRename(null);
      setRemove(null);
    } catch (e) {
      notify(errorText(e), "error");
    }
  }
  function newCompose() {
    const a =
      accounts.find((a) => a.isDefault && a.enabled) ||
      accounts.find((a) => a.enabled);
    if (!a) {
      setAccountModal("new");
      return;
    }
    setCompose({
      id: crypto.randomUUID(),
      accountId: a.id,
      to: "",
      cc: "",
      subject: "",
      body: "",
      attachments: [],
      inReplyTo: "",
      references: "",
    });
  }
  const enabledAccounts = accounts.filter((a) => a.enabled);
  const issues = enabledAccounts.flatMap((a) =>
    syncErrors[a.id] ? [syncIssue(a.auth?.method, syncErrors[a.id])] : [],
  );
  const syncStatus = syncLabel(Object.values(syncJobs), lastSync, statusNow, {
    online,
    issues,
    accounts: enabledAccounts.length,
  });
  const title = combined
    ? "Все входящие"
    : mailbox
      ? mailboxes?.find((m) => m.name === mailbox)?.displayName || "Папка"
      : navigation.find((n) => n[0] === folder)?.[1] || "Входящие";
  const visibleDrafts = drafts.filter(
    (d) =>
      (!accountId || d.accountId === accountId) &&
      accounts.some((a) => a.id === d.accountId && a.enabled) &&
      (!query ||
        `${d.to} ${d.subject} ${d.body}`
          .toLowerCase()
          .includes(query.toLowerCase())) &&
      (filter !== "attachments" || d.attachments.length > 0) &&
      filter !== "unread",
  );
  const countFor = (id: string, name: string) =>
    countsByAccount.get(id)?.get(/^inbox$/i.test(name) ? "INBOX" : name);
  const unreadFor = (id: string, name: string, kind: string) =>
    folderUnread(countFor(id, name), kind, readChanges);
  const inboxCount = (id: string) =>
    unreadFor(
      id,
      sections[id]?.standard.get("inbox")?.name || "INBOX",
      "inbox",
    );
  const inboxCounts = accounts
    .filter((account) => account.enabled)
    .map((account) => inboxCount(account.id));
  const combinedCount = inboxCounts.reduce<number>(
    (total, count) => total + (count ?? 0),
    0,
  );
  const combinedTarget = {
    scope: {},
    label: "Все входящие",
    count: inboxCounts.every((count) => count !== undefined)
      ? combinedCount
      : undefined,
  };
  function accountUnread(account: Account) {
    // Gmail folders can describe overlapping sets of messages.
    if (account.imap.host.toLowerCase() === "imap.gmail.com") return undefined;
    const folders = catalog[account.id];
    if (!folders?.length) return undefined;
    const unique = new Set(
      folders.map(({ name }) => (/^inbox$/i.test(name) ? "INBOX" : name)),
    );
    const known = [...unique].map((name) => countFor(account.id, name)?.[2]);
    return known.every((count) => count !== undefined)
      ? known.reduce<number>((total, count) => total + (count ?? 0), 0)
      : undefined;
  }
  const sortedMessages = useMemo(() => {
    const sorted = messages
      .map((message) => ({
        ...message,
        read: readingStatus(message, readChanges),
      }))
      .filter((message) => filter !== "unread" || !message.read);
    sorted.sort((a, b) => {
      if (messageSort === "newest") return b.date - a.date;
      if (messageSort === "oldest") return a.date - b.date;
      const bySender = senderCollator.compare(
        (a.recipient?.first || correspondent(a)).normalize("NFKC"),
        (b.recipient?.first || correspondent(b)).normalize("NFKC"),
      );
      if (bySender !== 0)
        return messageSort === "sender-asc" ? bySender : -bySender;
      return b.date - a.date;
    });
    return sorted;
  }, [messages, messageSort, filter, readChanges]);
  const index = sortedMessages.findIndex((m) => m.id === selectedId);
  return (
    <div
      className="app-shell"
      data-holiday={
        holiday.enabled ? (holiday.visible ? "on" : "paused") : undefined
      }
    >
      <aside className="sidebar" style={{ width: columnWidths.sidebar }}>
        {holiday.enabled && <HolidayFlakes />}
        <div className="brand">
          <div className="brand-icon">
            <Mail size={23} />
          </div>
          <div>
            <b>Почта</b>
            <span>ВАШЕ ЛИЧНОЕ ПРОСТРАНСТВО</span>
          </div>
        </div>
        <button className="compose-button" onClick={newCompose}>
          <PenLine size={18} />
          Написать письмо
          <Plus size={16} />
        </button>
        <div className="accounts-heading">
          <span className="section-label">АККАУНТЫ</span>
          <button
            className="icon-button"
            title="Добавить аккаунт"
            onClick={() => setAccountModal("new")}
          >
            <Plus size={17} />
          </button>
        </div>
        <div className="account-list">
          {multipleAccounts && (
            <button
              className={`nav-item ${combined ? "active" : ""}`}
              aria-current={combined ? "page" : undefined}
              onClick={() => navigate("", "inbox")}
              onContextMenu={(event) => openFolderMenu(event, combinedTarget)}
            >
              <Inbox size={15} />
              <span>Все входящие</span>
              <UnreadBadge count={combinedTarget.count} />
            </button>
          )}
          {accounts.map((a, i) => {
            const expanded = a.enabled && expandedAccounts.includes(a.id);
            const selectedAccount = a.id === accountId;
            const busy = syncingIds.has(a.id);
            const syncError = a.enabled ? syncErrors[a.id] : undefined;
            const signIn =
              !!syncError && needsSignIn(a.auth?.method, syncError);
            const issue =
              !a.enabled || busy
                ? undefined
                : !online
                  ? "offline"
                  : syncError
                    ? syncIssue(a.auth?.method, syncError)
                    : undefined;
            const Icon = issue
              ? {
                  offline: WifiOff,
                  server: ServerOff,
                  timeout: CircleAlert,
                  auth: KeyRound,
                  tls: ShieldAlert,
                  unknown: CircleAlert,
                }[issue]
              : RefreshCw;
            const action =
              issue === "auth"
                ? signIn
                  ? "Войти снова"
                  : "Изменить подключение"
                : issue === "offline"
                  ? "Запланировать обновление"
                  : "Обновить почту";
            const hint = busy
              ? "Синхронизация…"
              : issue
                ? `${syncMessages[issue]} · ${action}`
                : action;
            const Arrow = expanded ? ChevronDown : ChevronRight;
            return (
              <div key={a.id}>
                <div
                  className={`account-row ${a.id === accountId ? "chosen" : ""} ${!a.enabled ? "disabled-account" : ""}`}
                >
                  <button
                    className="icon-button account-toggle"
                    aria-label={`${expanded ? "Свернуть" : "Раскрыть"} ${accountLabel(a)}`}
                    aria-expanded={expanded}
                    disabled={!a.enabled}
                    onClick={() =>
                      setExpandedAccounts((ids) =>
                        ids.includes(a.id)
                          ? ids.filter((id) => id !== a.id)
                          : [...ids, a.id],
                      )
                    }
                  >
                    <Arrow size={14} />
                  </button>
                  <button
                    className="account-select"
                    disabled={!a.enabled}
                    onClick={() => {
                      setExpandedAccounts((ids) =>
                        ids.includes(a.id) ? ids : [...ids, a.id],
                      );
                      navigate(a.id, "inbox");
                    }}
                  >
                    <span className={`account-avatar color-${i % 4}`}>
                      {initials(accountDisplayName(a))}
                    </span>
                    <span className="account-copy">
                      <strong>
                        <span title={accountLabel(a)}>{accountLabel(a)}</span>
                        {a.isDefault && (
                          <span title="По умолчанию" className="default-dot" />
                        )}
                      </strong>
                      {!a.enabled && <small>Отключён</small>}
                    </span>
                    {a.enabled && <UnreadBadge count={inboxCount(a.id)} />}
                  </button>
                  <button
                    className={`icon-button account-refresh${issue ? (isTemporary(issue) ? " warning" : " error") : ""}`}
                    aria-label={`${hint} · ${accountLabel(a)}`}
                    title={hint}
                    disabled={
                      !a.enabled ||
                      busy ||
                      (signIn ? !!reauthorizing : reauthorizing === a.id)
                    }
                    aria-busy={busy}
                    onClick={() => {
                      if (issue !== "auth") void sync([a]);
                      else if (signIn) void loginAgain(a);
                      else setAccountModal(a);
                    }}
                  >
                    <Icon size={13} className={busy ? "spin" : ""} />
                  </button>
                  <button
                    className="icon-button account-more"
                    aria-label={`Меню ${accountLabel(a)}`}
                    aria-expanded={menu === a.id}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setMenuAnchor({ left: rect.right + 4, top: rect.top });
                      setMenu(menu === a.id ? "" : a.id);
                    }}
                  >
                    <MoreHorizontal size={17} />
                  </button>
                  {syncError && (
                    <small
                      className="account-sync-error"
                      title={syncError}
                      hidden={busy}
                      role="status"
                    >
                      {signIn
                        ? "Требуется повторный вход"
                        : "Не удалось обновить"}
                    </small>
                  )}
                  {menu === a.id &&
                    createPortal(
                      <>
                        <button
                          className="menu-backdrop"
                          aria-label="Закрыть меню"
                          onClick={() => setMenu("")}
                        />
                        <div
                          className="account-menu"
                          ref={(panel) => {
                            if (panel)
                              panel.style.top = `${Math.max(8, Math.min(menuAnchor.top, window.innerHeight - panel.offsetHeight - 8))}px`;
                          }}
                          style={{ left: menuAnchor.left }}
                        >
                          <button
                            disabled={
                              !a.enabled || busy || reauthorizing === a.id
                            }
                            onClick={() => {
                              setMenu("");
                              void sync([a]);
                            }}
                          >
                            Синхронизировать
                          </button>
                          <button
                            disabled={!a.enabled || !!readChanges.length}
                            onClick={() => {
                              setMenu("");
                              setConfirmRead({
                                scope: { accountId: a.id },
                                label: accountLabel(a),
                                count: accountUnread(a),
                              });
                            }}
                          >
                            Отметить все как прочитанные
                          </button>
                          {a.auth?.method === "oauth" && (
                            <button
                              disabled={!a.enabled || busy || !!reauthorizing}
                              onClick={() => void loginAgain(a)}
                            >
                              {reauthorizing === a.id
                                ? "Ожидаем вход…"
                                : "Войти снова"}
                            </button>
                          )}
                          <button
                            disabled={!a.enabled}
                            onClick={() => void accountAction(a, "default")}
                          >
                            По умолчанию для отправки
                          </button>
                          <button
                            onClick={() => {
                              setMenu("");
                              setRename(a);
                              setNewName(a.name);
                            }}
                          >
                            Переименовать
                          </button>
                          <button
                            onClick={() => {
                              setMenu("");
                              setAccountModal(a);
                            }}
                          >
                            Редактировать подключение
                          </button>
                          <button
                            onClick={() => void accountAction(a, "toggle")}
                          >
                            {a.enabled ? "Отключить" : "Включить"}
                          </button>
                          <button
                            className="danger-text"
                            onClick={() => {
                              setMenu("");
                              setRemove(a);
                            }}
                          >
                            Удалить аккаунт
                          </button>
                        </div>
                      </>,
                      document.body,
                    )}
                </div>
                {expanded && (
                  <nav
                    className="account-folders"
                    aria-label={`Папки ${accountLabel(a)}`}
                  >
                    {navigation.map(([id, label, Icon]) => {
                      const active =
                        selectedAccount && !mailbox && folder === id;
                      const name =
                        sections[a.id]?.standard.get(id)?.name ||
                        (id === "inbox" ? "INBOX" : "");
                      const unread = name
                        ? unreadFor(a.id, name, id)
                        : undefined;
                      const count =
                        id === "drafts"
                          ? (countFor(a.id, name)?.[3] ?? 0) +
                            drafts.filter((draft) => draft.accountId === a.id)
                              .length
                          : unread;
                      return (
                        <button
                          key={id}
                          className={`nav-item ${active ? "active" : ""}`}
                          aria-current={active ? "page" : undefined}
                          onClick={() => navigate(a.id, id)}
                          onContextMenu={
                            name
                              ? (event) =>
                                  openFolderMenu(event, {
                                    scope: { accountId: a.id, mailbox: name },
                                    label: `${accountLabel(a)} · ${label}`,
                                    count: unread,
                                  })
                              : undefined
                          }
                        >
                          <Icon size={15} />
                          <span>{label}</span>
                          <UnreadBadge count={count} />
                        </button>
                      );
                    })}
                    <FolderBranch
                      nodes={sections[a.id]?.custom || []}
                      selected={selectedAccount ? mailbox : ""}
                      onSelect={(m) => navigate(a.id, "other", m.name)}
                      count={(m) => unreadFor(a.id, m.name, m.kind)}
                      onMenu={(event, m) =>
                        openFolderMenu(event, {
                          scope: { accountId: a.id, mailbox: m.name },
                          label: `${accountLabel(a)} · ${m.displayName}`,
                          count: unreadFor(a.id, m.name, m.kind),
                        })
                      }
                    />
                  </nav>
                )}
              </div>
            );
          })}
          {!accounts.length && (
            <button
              className="add-first"
              onClick={() => setAccountModal("new")}
            >
              <Plus size={18} />
              <span>Добавьте первый ящик</span>
            </button>
          )}
        </div>
        <div className="sidebar-bottom">
          <div className="sidebar-privacy">
            <ShieldCheck size={17} />
            Только на вашем устройстве
          </div>
          <div className="sidebar-footer-row">
            <button
              className="author-link"
              onClick={() =>
                void api("open_author_site").catch((error) =>
                  notify(errorText(error), "error"),
                )
              }
            >
              Morfius
            </button>
            {version && <span className="app-version">v{version}</span>}
            {update && (
              <button
                className="update-badge"
                title={`Доступна новая версия v${update.version}`}
                aria-label={`Обновить: доступна новая версия v${update.version}`}
                onClick={() => updates.setDialog(true)}
              >
                <CircleArrowUp size={11} aria-hidden="true" />
                Обновить
              </button>
            )}
            {desktop && (
              <UpdateSettings
                automatic={updates.automatic}
                onChange={updates.changePreference}
                holiday={holiday.enabled}
                onHolidayChange={holiday.change}
              />
            )}
          </div>
        </div>
      </aside>
      {columnResizer("sidebar", "Изменить ширину боковой панели")}
      <main>
        <header className="topbar" style={{ height: topbarHeight }}>
          {holiday.enabled && <HolidayFlakes />}
          <div className="search-box">
            <Search size={19} />
            <input
              ref={searchRef}
              placeholder="Поиск по вашей почте"
              aria-label="Поиск по почте"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search ? (
              <button
                className="icon-button"
                title="Очистить поиск"
                onClick={() => setSearch("")}
              >
                <X size={15} />
              </button>
            ) : (
              <kbd>
                {navigator.platform.startsWith("Mac") ? "⌘ K" : "Ctrl K"}
              </kbd>
            )}
          </div>
          {syncStatus && (
            <div
              className={`topbar-status${syncing ? " active" : ""}`}
              role="status"
            >
              {syncing &&
                syncStatus !== syncMessages.offline &&
                (holiday.enabled ? (
                  <span className="holiday-tree" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                ) : (
                  <RefreshCw size={12} className="spin" aria-hidden="true" />
                ))}
              <span>{syncStatus}</span>
            </div>
          )}
          <div
            className={`topbar-resizer${activeResizer === "topbar" ? " active" : ""}`}
            role="separator"
            aria-label="Изменить высоту верхней панели"
            aria-orientation="horizontal"
            aria-valuemin={MIN_TOPBAR_HEIGHT}
            aria-valuemax={MAX_TOPBAR_HEIGHT}
            aria-valuenow={topbarHeight}
            title="Перетащите для изменения высоты · Двойной щелчок — сброс"
            tabIndex={0}
            onPointerDown={(event) => startResize("topbar", event)}
            onDoubleClick={() => setTopbarHeight(DEFAULT_TOPBAR_HEIGHT)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
              event.preventDefault();
              setTopbarHeight((current) =>
                fitTopbarHeight(current + (event.key === "ArrowDown" ? 8 : -8)),
              );
            }}
          />
        </header>
        {!desktop && (
          <div className="preview-banner">
            Предпросмотр интерфейса · Для работы с почтой запустите
            desktop-приложение: <code>npm run tauri dev</code>
          </div>
        )}
        <div className="mail-layout">
          <section
            className="message-list"
            style={{ width: columnWidths.messageList }}
          >
            <div className="list-heading">
              <span className="eyebrow">ВАША ПОЧТА, БЕЗ ЛИШНЕГО</span>
              {combined && (
                <button
                  className="text-button combined-read"
                  disabled={!!readChanges.length}
                  onClick={() => setConfirmRead(combinedTarget)}
                >
                  Отметить все как прочитанные
                </button>
              )}
              <h1>
                <span className="list-title" title={title}>
                  {title}
                </span>
                <span>
                  {sortedMessages.length +
                    (!mailbox && folder === "drafts"
                      ? visibleDrafts.length
                      : 0)}
                </span>
              </h1>
              <CustomDropdown
                className="sort-dropdown"
                ariaLabel="Сортировка писем"
                icon={<ArrowUpDown size={13} />}
                options={MESSAGE_SORT_OPTIONS}
                value={messageSort}
                onChange={setMessageSort}
              />
            </div>
            <div className="tabs">
              {[
                ["all", "Все"],
                ["unread", "Непрочитанные"],
                ["attachments", "С вложениями"],
              ].map(([id, label]) => (
                <button
                  className={filter === id ? "selected" : ""}
                  key={id}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="list-scroll">
              {!mailbox &&
                folder === "drafts" &&
                visibleDrafts.map((d) => (
                  <button
                    className="message-card"
                    key={d.id}
                    onClick={() => setCompose(d)}
                  >
                    <div className="card-top">
                      <span className="sender-name">
                        <strong>{recipientText(d.recipient)}</strong>
                      </span>
                      <FileText size={14} />
                    </div>
                    <h3>{d.subject || "Без темы"}</h3>
                    <p>{d.body || "Пустой черновик"}</p>
                    <span className="account-tag">Локальный черновик</span>
                  </button>
                ))}
              {sortedMessages.map((m) => {
                const badge = accountBadge(accountId, accounts, m.accountId);
                return (
                  <button
                    className={`message-card ${m.id === selectedId ? "selected" : ""} ${!m.read ? "unread" : ""}`}
                    key={m.id}
                    onClick={() => void choose(m)}
                  >
                    <div className="card-top">
                      <span className="sender-name">
                        {!m.read && <i />}
                        <strong>{correspondent(m)}</strong>
                      </span>
                      <time>{dateLabel(m.date)}</time>
                    </div>
                    <h3>{m.subject || "Без темы"}</h3>
                    <p>{m.snippet || "Нет текстового предпросмотра"}</p>
                    {(badge || m.hasAttachments || m.starred) && (
                      <div className="card-bottom">
                        {badge && (
                          <span className="account-tag" title={badge}>
                            {badge}
                          </span>
                        )}
                        <span>
                          {m.hasAttachments && <Paperclip size={13} />}{" "}
                          {m.starred && <Star size={13} className="starred" />}
                        </span>
                      </div>
                    )}
                  </button>
                );
              })}
              {!sortedMessages.length &&
                !(!mailbox && folder === "drafts" && visibleDrafts.length) && (
                  <div className="list-empty">
                    <div className="empty-mini">
                      <Inbox size={28} />
                    </div>
                    <h3>
                      {search
                        ? "Ничего не найдено"
                        : !accounts.length
                          ? "Здесь будет ваша почта"
                          : "Пока писем нет"}
                    </h3>
                    <p>
                      {search
                        ? "Попробуйте другое имя, адрес или тему."
                        : !accounts.length
                          ? "Подключите аккаунт, чтобы получить первые письма."
                          : "Обновите почту или выберите другую папку."}
                    </p>
                    {!accounts.length && (
                      <button
                        className="text-button"
                        onClick={() => setAccountModal("new")}
                      >
                        Добавить аккаунт <ArrowUpRight size={14} />
                      </button>
                    )}
                  </div>
                )}
            </div>
          </section>
          {columnResizer(
            "messageList",
            "Изменить ширину списка и области чтения",
          )}
          <section className="viewer">
            {selected ? (
              <>
                <div className="viewer-toolbar">
                  <button
                    className="toolbar-reply"
                    onClick={() => setCompose(reply(selected, accounts))}
                  >
                    <Reply size={17} />
                    Ответить
                  </button>
                  <button
                    className="icon-button"
                    title="Ответить всем"
                    onClick={() => setCompose(reply(selected, accounts, true))}
                  >
                    <ReplyAll size={18} />
                  </button>
                  <span className="toolbar-divider" />
                  <button
                    className={`icon-button ${selected.starred ? "starred" : ""}`}
                    title={
                      selected.starred ? "Убрать звезду" : "Пометить звездой"
                    }
                    disabled={acting}
                    onClick={() =>
                      void action(selected.starred ? "unstar" : "star")
                    }
                  >
                    <Star size={18} />
                  </button>
                  <button
                    className="icon-button"
                    title={
                      selected.read
                        ? "Пометить непрочитанным"
                        : "Пометить прочитанным"
                    }
                    disabled={
                      acting ||
                      readChanges.some((change) =>
                        "scope" in change
                          ? inReadScope(change.scope, selected)
                          : change.id === selected.id,
                      )
                    }
                    onClick={() =>
                      void action(selected.read ? "unread" : "read")
                    }
                  >
                    {selected.read ? (
                      <Mail size={18} />
                    ) : (
                      <MailOpen size={18} />
                    )}
                  </button>
                  <button
                    className="icon-button"
                    title="Переместить в корзину"
                    disabled={acting || selected.kind === "trash"}
                    onClick={() => void action("delete")}
                  >
                    <Trash2 size={18} />
                  </button>
                  <span className="spacer" />
                  <small>
                    {index >= 0 ? index + 1 : "—"} из {sortedMessages.length}
                  </small>
                  <button
                    className="icon-button"
                    title="Предыдущее письмо"
                    disabled={index <= 0}
                    onClick={() => void choose(sortedMessages[index - 1])}
                  >
                    <ChevronLeft size={17} />
                  </button>
                  <button
                    className="icon-button"
                    title="Следующее письмо"
                    disabled={index < 0 || index >= sortedMessages.length - 1}
                    onClick={() => void choose(sortedMessages[index + 1])}
                  >
                    <ChevronRight size={17} />
                  </button>
                </div>
                <article className="message-content">
                  <MessageHeader
                    key={selected.id}
                    message={selected}
                    account={
                      accounts.find((a) => a.id === selected.accountId)?.email
                    }
                    folder={
                      navigation.find((n) => n[0] === selected.kind)?.[1] ||
                      selected.folder
                    }
                  />
                  {selected.attachments.length > 0 && (
                    <div className="attachments">
                      <h4>
                        <Paperclip size={16} /> Вложения ·{" "}
                        {selected.attachments.length}
                      </h4>
                      {selected.attachments.map((a, i) => (
                        <button
                          className="attachment"
                          key={i}
                          onClick={() =>
                            void api("save_attachment", {
                              id: selected.id,
                              index: i,
                            }).catch((e) => notify(errorText(e), "error"))
                          }
                        >
                          <div className="file-icon">
                            <FileText size={21} />
                          </div>
                          <span>
                            <strong>{a.name}</strong>
                            <small>{(a.size / 1024).toFixed(1)} КБ</small>
                          </span>
                          <ArrowDownToLine size={16} />
                        </button>
                      ))}
                    </div>
                  )}
                  {selected.html && (
                    <div className="images-notice">
                      <ShieldCheck size={14} />
                      {images
                        ? "Внешние изображения разрешены для этого письма"
                        : "Внешние изображения заблокированы"}
                      <button onClick={() => setImages(!images)}>
                        {images ? "Заблокировать" : "Загрузить изображения"}
                      </button>
                    </div>
                  )}
                  {selected.html ? (
                    <iframe
                      title="Содержимое письма"
                      className="email-frame"
                      sandbox=""
                      referrerPolicy="no-referrer"
                      srcDoc={html}
                    />
                  ) : (
                    <div className="text-body">
                      {selected.text || "В письме нет текстового содержимого."}
                    </div>
                  )}
                  <div className="bottom-reply">
                    <button
                      className="secondary"
                      onClick={() => setCompose(reply(selected, accounts))}
                    >
                      <Reply size={17} />
                      Ответить
                    </button>
                    <button
                      className="secondary"
                      onClick={() =>
                        setCompose(reply(selected, accounts, true))
                      }
                    >
                      <ReplyAll size={17} />
                      Ответить всем
                    </button>
                  </div>
                </article>
              </>
            ) : loading ? (
              <div className="welcome">
                <LoaderCircle size={30} className="spin" />
                <h2>Открываем письмо…</h2>
              </div>
            ) : (
              <div className="welcome">
                <div className="welcome-orbit">
                  <span />
                  <span />
                  <div className="welcome-icon">
                    <Mail size={42} strokeWidth={1.2} />
                  </div>
                  <i className="orbit-dot one" />
                  <i className="orbit-dot two" />
                </div>
                <span className="eyebrow">МЕНЬШЕ ШУМА. БОЛЬШЕ ВАЖНОГО.</span>
                <h2>
                  {accounts.length
                    ? "Место для вашей почты"
                    : "Вся ваша почта.\nВ одном месте."}
                </h2>
                <p>
                  {accounts.length
                    ? "Выберите письмо слева, чтобы прочитать его\nи продолжить разговор."
                    : "Рабочие и личные письма — рядом.\nПодключите первый аккаунт и начните с главного."}
                </p>
                {!accounts.length && (
                  <button
                    className="primary"
                    onClick={() => setAccountModal("new")}
                  >
                    <Plus size={17} />
                    Подключить аккаунт
                  </button>
                )}
                <div className="welcome-features">
                  <span>
                    <ShieldCheck size={15} />
                    Локально и приватно
                  </span>
                  <i />
                  <span>
                    <Mail size={15} />
                    Несколько аккаунтов
                  </span>
                </div>
                <div className="welcome-footer">
                  Никаких отвлечений. Только ваша почта.
                </div>
              </div>
            )}
          </section>
        </div>
      </main>
      {notice && <Toast key={notice.id} {...notice} onClose={closeNotice} />}
      {updates.dialog && update && (
        <Modal title="Доступно обновление" compact busy={!!updates.progress}
          onClose={() => updates.setDialog(false)}>
          <div className="small-form">
            <p>Текущая версия v{version} → Новая версия v{update.version}</p>
            {update.notes && <p className="update-notes">{update.notes.trim().slice(0, 1200)}</p>}
            {updates.progress && (
              <div role="status">
                <p>{updates.progress[1] && updates.progress[0] >= updates.progress[1]
                  ? "Проверяем подпись и устанавливаем обновление…"
                  : `Скачиваем обновление… ${Math.floor(updates.progress[0] / 1048576)} МБ`}</p>
                <progress aria-label="Скачивание обновления" max={updates.progress[1] || undefined}
                  value={updates.progress[1] ? updates.progress[0] : undefined} />
              </div>
            )}
            {updates.error && <p role="alert">{updates.error}</p>}
            {!update.installable && <p>Встроенное обновление недоступно. Скачайте официальный установщик.</p>}
            {(compose || accountModal || reauthorizing || acting || readChanges.length > 0) &&
              <p>Завершите текущую операцию перед перезапуском.</p>}
            <footer>
              {update.url && <button className="quiet" disabled={!!updates.progress}
                onClick={() => void api("open_update_release", { url: update.url }).catch((error) => updates.setError(errorText(error)))}>
                Скачать установщик
              </button>}
              {update.installable && <button className="primary"
                disabled={!!updates.progress || !!compose || !!accountModal || !!reauthorizing || acting || !!readChanges.length}
                onClick={() => void updates.install(update)}>Обновить и перезапустить</button>}
            </footer>
          </div>
        </Modal>
      )}
      {accountModal && (
        <AccountModal
          account={accountModal === "new" ? undefined : accountModal}
          onClose={() => setAccountModal(null)}
          onSaved={async (a, shouldSync) => {
            await loadAccounts();
            notify("Аккаунт сохранён", "success");
            if (shouldSync) void sync([a]);
          }}
        />
      )}
      {compose && (
        <ComposeModal
          initial={compose}
          accounts={accounts}
          onClose={() => {
            setCompose(null);
            void load().catch((e) => notify(errorText(e), "error"));
          }}
          onSent={(message) => {
            setCompose(null);
            notify(
              message,
              message === "Письмо отправлено" ? "success" : "info",
            );
            void load().catch((e) => notify(errorText(e), "error"));
            void sync(accounts);
          }}
        />
      )}
      {rename && (
        <Modal title="Переименовать аккаунт" onClose={() => setRename(null)}>
          <form
            className="small-form"
            onSubmit={(e) => {
              e.preventDefault();
              void accountAction(rename, "rename", newName);
            }}
          >
            <label>
              Название аккаунта
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={rename.email}
              />
            </label>
            <p>Адрес и настройки подключения останутся прежними.</p>
            <footer>
              <span className="spacer" />
              <button
                type="button"
                className="quiet"
                onClick={() => setRename(null)}
              >
                Отмена
              </button>
              <button className="primary">Сохранить</button>
            </footer>
          </form>
        </Modal>
      )}
      {remove && (
        <Modal title="Удалить аккаунт?" onClose={() => setRemove(null)}>
          <div className="small-form">
            <p>
              Удалить <strong>{remove.email}</strong>, его локальные письма,
              черновики и сохранённые пароли с этого устройства? Письма на
              сервере сохранятся.
            </p>
            <footer>
              <span className="spacer" />
              <button className="quiet" onClick={() => setRemove(null)}>
                Отмена
              </button>
              <button
                className="danger-button"
                onClick={() => void accountAction(remove, "delete")}
              >
                Удалить аккаунт
              </button>
            </footer>
          </div>
        </Modal>
      )}
      {folderMenu &&
        createPortal(
          <>
            <button
              className="menu-backdrop"
              aria-label="Закрыть меню"
              onClick={() => setFolderMenu(null)}
            />
            <div
              className="account-menu"
              style={{ left: folderMenu.x, top: folderMenu.y }}
            >
              <button
                autoFocus
                disabled={!!readChanges.length}
                onClick={() => {
                  setConfirmRead(folderMenu);
                  setFolderMenu(null);
                }}
              >
                Отметить все как прочитанные
              </button>
            </div>
          </>,
          document.body,
        )}
      {confirmRead && (
        <Modal
          title="Отметить все как прочитанные?"
          compact
          onClose={() => setConfirmRead(null)}
        >
          <div className="small-form">
            <p>
              <strong>{confirmRead.label}</strong>
            </p>
            <p>
              {confirmRead.count === undefined
                ? "Отметим все непрочитанные письма на сервере."
                : `Непрочитанных по последней синхронизации: ${confirmRead.count}`}
            </p>
            <footer>
              <span className="spacer" />
              <button className="quiet" onClick={() => setConfirmRead(null)}>
                Отмена
              </button>
              <button
                className="primary"
                disabled={!!readChanges.length}
                onClick={() => {
                  const { scope } = confirmRead;
                  setConfirmRead(null);
                  void runRead({ scope }, () =>
                    api<string[]>("mark_all_read", {
                      accountId: scope.accountId ?? null,
                      mailbox: scope.mailbox ?? null,
                    }),
                  );
                }}
              >
                Отметить
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </div>
  );
}
