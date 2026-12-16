use crate::{db, model::*};
use base64::{engine::general_purpose::STANDARD, Engine};
use lettre::{
    message::{header::ContentType, Attachment as MailAttachment, Mailbox, MultiPart, SinglePart},
    transport::smtp::authentication::{Credentials, Mechanism},
    SmtpTransport, Transport,
};
use mailparse::{MailHeaderMap, ParsedMail};
use serde::Serialize;
use std::{
    collections::{BTreeSet, HashMap},
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    path::Path,
    time::Duration,
};
const TIMEOUT: Duration = Duration::from_secs(25);
const SYNC_LIMIT: usize = 200;
const INITIAL_SYNC_LIMIT: usize = 50;
const SYNC_BATCH_SIZE: usize = 20;
#[derive(Clone, Debug, PartialEq, Eq)]
struct CachedUid {
    id: String,
    uid: u32,
    uid_validity: u32,
}
#[derive(Debug, PartialEq, Eq)]
struct FolderSyncPlan {
    new_uids: Vec<u32>,
    retained_uids: Vec<u32>,
    remove_ids: Vec<String>,
    validity_changed: bool,
}
fn folder_sync_plan(
    validity: u32,
    stored_validity: Option<u32>,
    server_uids: &BTreeSet<u32>,
    cached: &[CachedUid],
) -> FolderSyncPlan {
    let validity_changed = stored_validity.is_some_and(|stored| stored != validity)
        || cached
            .iter()
            .any(|message| message.uid_validity != validity);
    let cached_uids = if validity_changed {
        BTreeSet::new()
    } else {
        cached.iter().map(|message| message.uid).collect()
    };
    let new_uids = server_uids
        .iter()
        .rev()
        .take(SYNC_LIMIT)
        .filter(|uid| !cached_uids.contains(uid))
        .copied()
        .collect();
    let retained_uids = if validity_changed {
        Vec::new()
    } else {
        cached_uids.intersection(server_uids).copied().collect()
    };
    let remove_ids = cached
        .iter()
        .filter(|message| validity_changed || !server_uids.contains(&message.uid))
        .map(|message| message.id.clone())
        .collect();
    FolderSyncPlan {
        new_uids,
        retained_uids,
        remove_ids,
        validity_changed,
    }
}
fn uid_set(uids: &[u32]) -> String {
    uids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}
struct PreparedFolder {
    folder: String,
    kind: String,
    validity: u32,
    new_uids: Vec<u32>,
    retained_uids: Vec<u32>,
    remove_ids: Vec<String>,
    total: usize,
}
pub(crate) const OFFLINE: &str = "Нет подключения к интернету";
pub(crate) const SERVER: &str = "Почтовый сервер недоступен";
pub(crate) const TIMEOUT_ERROR: &str = "Превышено время ожидания";
pub(crate) const TLS_ERROR: &str = "Ошибка защищённого соединения";

pub(crate) fn network_error(error: &std::io::Error) -> Option<&'static str> {
    use std::io::ErrorKind::*;
    match error.kind() {
        NetworkUnreachable | NetworkDown => Some(OFFLINE),
        TimedOut | WouldBlock => Some(TIMEOUT_ERROR),
        ConnectionRefused | ConnectionReset | ConnectionAborted | HostUnreachable | BrokenPipe
        | UnexpectedEof | NotConnected => Some(SERVER),
        _ => None,
    }
}

fn imap_error(e: imap::Error) -> String {
    match e {
        imap::Error::Io(error) => network_error(&error).unwrap_or("IMAP: ошибка сети").into(),
        imap::Error::ConnectionLost => SERVER.into(),
        imap::Error::No(reason) if reason.to_ascii_uppercase().contains("[UNAVAILABLE]") => {
            SERVER.into()
        }
        imap::Error::Tls(_) | imap::Error::TlsHandshake(_) => TLS_ERROR.into(),
        _ => "IMAP: сервер отклонил запрос. Проверьте подключение и доступ к папке".into(),
    }
}

fn authentication_rejected(error: &imap::Error) -> bool {
    let imap::Error::No(reason) = error else {
        return false;
    };
    let reason = reason.to_ascii_lowercase();
    !reason.contains("[unavailable]")
        && [
            "[authenticationfailed]",
            "[expired]",
            "invalid credentials",
            "authentication failed",
            "invalid password",
        ]
        .iter()
        .any(|marker| reason.contains(marker))
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncProgress {
    pub loaded: usize,
    pub total: Option<usize>,
}
pub enum Job<'a> {
    Test,
    Sync(&'a Path, &'a dyn Fn(SyncProgress), Option<&'a str>),
    Action(&'a Path, &'a str, &'a str),
    MarkRead(&'a Path, Option<&'a str>, bool),
    Append(&'a [u8]),
}
pub fn run(a: &Account, password: &str, job: Job) -> Result<String> {
    let addrs = (a.imap.host.as_str(), a.imap.port)
        .to_socket_addrs()
        .map_err(|error| network_error(&error).unwrap_or(SERVER).to_string())?;
    let mut socket = None;
    let mut failure = SERVER;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, TIMEOUT) {
            Ok(s) => {
                socket = Some(s);
                break;
            }
            Err(error) => {
                let cause = network_error(&error).unwrap_or(SERVER);
                if failure != TIMEOUT_ERROR {
                    failure = cause;
                }
            }
        }
    }
    let socket = socket.ok_or(failure)?;
    socket
        .set_read_timeout(Some(TIMEOUT))
        .map_err(|_| "Ошибка настройки сети")?;
    socket
        .set_write_timeout(Some(TIMEOUT))
        .map_err(|_| "Ошибка настройки сети")?;
    let tls = native_tls::TlsConnector::new().map_err(|_| TLS_ERROR)?;
    match a.imap.security {
        Security::Tls => {
            let stream = tls
                .connect(&a.imap.host, socket)
                .map_err(|error| match error {
                    native_tls::HandshakeError::WouldBlock(_) => TIMEOUT_ERROR,
                    native_tls::HandshakeError::Failure(error) => {
                        use std::error::Error;
                        error
                            .source()
                            .and_then(|cause| cause.downcast_ref::<std::io::Error>())
                            .and_then(network_error)
                            .unwrap_or(TLS_ERROR)
                    }
                })?;
            let mut client = imap::Client::new(stream);
            client.read_greeting().map_err(imap_error)?;
            login_run(client, a, password, job)
        }
        Security::Starttls => {
            let mut client = imap::Client::new(socket);
            client.read_greeting().map_err(imap_error)?;
            let client = client.secure(&a.imap.host, &tls).map_err(imap_error)?;
            login_run(client, a, password, job)
        }
        Security::None => {
            let mut client = imap::Client::new(socket);
            client.read_greeting().map_err(imap_error)?;
            login_run(client, a, password, job)
        }
    }
}
struct Xoauth<'a> {
    login: &'a str,
    token: &'a str,
}
impl imap::Authenticator for Xoauth<'_> {
    type Response = String;
    fn process(&self, challenge: &[u8]) -> String {
        if !challenge.is_empty() {
            return String::new();
        }
        format!("user={}\x01auth=Bearer {}\x01\x01", self.login, self.token)
    }
}
fn login_run<T: Read + Write>(
    client: imap::Client<T>,
    a: &Account,
    p: &str,
    job: Job,
) -> Result<String> {
    let mut s = if matches!(a.auth, AuthMethod::Oauth { .. }) {
        client
            .authenticate(
                "XOAUTH2",
                &Xoauth {
                    login: &a.imap.login,
                    token: p,
                },
            )
            .map_err(|(error, _)| match (&a.auth, error) {
                (AuthMethod::Oauth { provider }, error) if authentication_rejected(&error) => {
                    crate::oauth::reauth_message(provider)
                }
                (_, error) => imap_error(error),
            })?
    } else {
        client.login(&a.imap.login, p).map_err(|(error, _)| {
            if authentication_rejected(&error) {
                "Требуется повторная авторизация".into()
            } else {
                imap_error(error)
            }
        })?
    };
    let result = execute(&mut s, a, job);
    if result.is_ok() {
        let _ = s.logout();
    }
    result
}
// Keep the wire name for SELECT/cache keys; decode modified UTF-7 only for display.
pub fn mailbox_display_name(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        rest = &rest[start + 1..];
        let Some(end) = rest.find('-') else {
            out.push('&');
            out.push_str(rest);
            return out;
        };
        let part = &rest[..end];
        if part.is_empty() {
            out.push('&');
        } else {
            let decoded =
                base64::engine::general_purpose::STANDARD_NO_PAD.decode(part.replace(',', "/"));
            let text = decoded.ok().filter(|b| b.len() % 2 == 0).and_then(|b| {
                String::from_utf16(
                    &b.as_chunks::<2>()
                        .0
                        .iter()
                        .map(|c| u16::from_be_bytes(*c))
                        .collect::<Vec<_>>(),
                )
                .ok()
            });
            if let Some(text) = text {
                out.push_str(&text);
            } else {
                out.push('&');
                out.push_str(part);
                out.push('-');
            }
        }
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}
fn special_use(
    name: &str,
    attributes: &[imap::types::NameAttribute<'_>],
    host: &str,
) -> Option<&'static str> {
    if name.eq_ignore_ascii_case("INBOX") {
        return Some("inbox");
    }
    for attribute in attributes {
        let imap::types::NameAttribute::Custom(flag) = attribute else {
            continue;
        };
        let kind = match flag.to_ascii_lowercase().as_str() {
            "\\inbox" => "inbox",
            "\\sent" => "sent",
            "\\trash" => "trash",
            "\\junk" => "spam",
            "\\drafts" => "drafts",
            "\\archive" => "archive",
            "\\spam" if host.eq_ignore_ascii_case("imap.mail.ru") => "spam",
            _ => continue,
        };
        return Some(kind);
    }
    None
}

fn fallback_folder_kind(name: &str, host: &str) -> &'static str {
    let n = mailbox_display_name(name).to_lowercase();
    match n.as_str() {
        "входящие" if host.eq_ignore_ascii_case("imap.mail.ru") => "inbox",
        "[gmail]/sent mail" if host.eq_ignore_ascii_case("imap.gmail.com") => "sent",
        "[gmail]/spam" if host.eq_ignore_ascii_case("imap.gmail.com") => "spam",
        "sent" | "sent items" | "sent messages" | "отправленные" => "sent",
        "trash" | "deleted items" | "deleted messages" | "корзина" => "trash",
        "spam" | "junk" | "junk e-mail" | "спам" => "spam",
        "drafts" | "черновики" => "drafts",
        "archive" | "архив" => "archive",
        _ => "other",
    }
}
fn folders<T: Read + Write>(
    s: &mut imap::Session<T>,
    host: &str,
) -> Result<Vec<crate::model::Mailbox>> {
    let names = s.list(None, Some("*")).map_err(imap_error)?;
    let selectable = names.iter().filter(|n| {
        !n.attributes().iter().any(|attribute| match attribute {
            imap::types::NameAttribute::NoSelect => true,
            imap::types::NameAttribute::Custom(flag) => {
                flag.eq_ignore_ascii_case("\\Noselect")
                    || flag.eq_ignore_ascii_case("\\NonExistent")
            }
            _ => false,
        })
    });
    let identified: BTreeSet<_> = selectable
        .clone()
        .filter_map(|n| special_use(n.name(), n.attributes(), host))
        .collect();
    Ok(selectable
        .map(|n| crate::model::Mailbox {
            name: n.name().into(),
            display_name: mailbox_display_name(n.name()),
            kind: special_use(n.name(), n.attributes(), host)
                .unwrap_or_else(|| {
                    let fallback = fallback_folder_kind(n.name(), host);
                    if identified.contains(fallback) {
                        "other"
                    } else {
                        fallback
                    }
                })
                .into(),
            delimiter: n.delimiter().map(str::to_owned),
        })
        .collect())
}
fn mailbox_matches(left: &str, right: &str) -> bool {
    left == right || (left.eq_ignore_ascii_case("INBOX") && right.eq_ignore_ascii_case("INBOX"))
}

fn refresh_folder_count<T: Read + Write>(
    s: &mut imap::Session<T>,
    c: &rusqlite::Connection,
    account: &str,
    name: &str,
) -> Result<()> {
    use imap::types::{StatusAttribute, UnsolicitedResponse};
    // imap 2.4 delivers STATUS data through the unsolicited response channel.
    for _ in s.unsolicited_responses.try_iter() {}
    s.status(name, "(UNSEEN MESSAGES)").map_err(imap_error)?;
    let attributes = s
        .unsolicited_responses
        .try_iter()
        .filter_map(|response| match response {
            UnsolicitedResponse::Status {
                mailbox,
                attributes,
            } if mailbox_matches(&mailbox, name) => Some(attributes),
            _ => None,
        })
        .last()
        .ok_or("IMAP: сервер не вернул STATUS папки")?;
    let mut unread = None;
    let mut total = None;
    for attribute in attributes {
        match attribute {
            StatusAttribute::Unseen(count) => unread = Some(count as usize),
            StatusAttribute::Messages(count) => total = Some(count as usize),
            _ => {}
        }
    }
    db::save_folder_count(
        c,
        account,
        name,
        unread.ok_or("IMAP: сервер не сообщил число непрочитанных")?,
        total.ok_or("IMAP: сервер не сообщил число писем")?,
    )
}

fn refresh_gmail_inbox<T: Read + Write>(
    s: &mut imap::Session<T>,
    c: &rusqlite::Connection,
    account: &Account,
    selected: &str,
) {
    if !account.imap.host.eq_ignore_ascii_case("imap.gmail.com")
        || mailbox_matches(selected, "INBOX")
    {
        return;
    }
    if let Ok(Some(inbox)) = db::mailboxes(c, &account.id).map(|folders| {
        folders
            .into_iter()
            .find(|f| mailbox_matches(&f.name, "INBOX"))
    }) {
        let _ = refresh_folder_count(s, c, &account.id, &inbox.name);
    }
}

fn mark_mailbox_read<T: Read + Write>(
    s: &mut imap::Session<T>,
    c: &mut rusqlite::Connection,
    account: &str,
    name: &str,
) -> Result<()> {
    let mailbox = s.select(name).map_err(imap_error)?;
    let validity = mailbox
        .uid_validity
        .ok_or("IMAP: сервер не сообщил UIDVALIDITY")?;
    let mut initial = s.uid_search("UNSEEN UNDELETED").map_err(imap_error)?;
    let mut uids: Vec<_> = initial.iter().copied().collect();
    uids.sort_unstable();
    let mut write_result = Ok(());
    for chunk in uids.chunks(500) {
        if let Err(error) = s.uid_store(uid_set(chunk), "+FLAGS.SILENT (\\Seen)") {
            write_result = Err(imap_error(error));
            break;
        }
        for uid in chunk {
            initial.remove(uid);
        }
    }
    // Re-read flags even after a partial failure so successful batches stay reflected locally.
    let remaining = if uids.is_empty() {
        initial
    } else {
        match s.uid_search("UNSEEN UNDELETED") {
            Ok(remaining) => remaining,
            Err(error) => {
                let tx = c.transaction().map_err(db::err)?;
                db::reconcile_read(&tx, account, name, validity, &initial)?;
                db::forget_folder_count(&tx, account, name)?;
                tx.commit().map_err(db::err)?;
                return write_result.and(Err(imap_error(error)));
            }
        }
    };
    let tx = c.transaction().map_err(db::err)?;
    db::reconcile_read(&tx, account, name, validity, &remaining)?;
    db::save_folder_count(&tx, account, name, remaining.len(), mailbox.exists as usize)?;
    tx.commit().map_err(db::err)?;
    write_result
}

fn execute<T: Read + Write>(s: &mut imap::Session<T>, a: &Account, job: Job) -> Result<String> {
    match job {
        Job::Test => {
            s.noop().map_err(imap_error)?;
            Ok("IMAP подключён".into())
        }
        Job::Sync(path, on_progress, mailbox) => {
            let mut c = db::open(path)?;
            let mut prepared = Vec::new();
            let mut new_total = 0;
            let mut sync_folders = folders(s, &a.imap.host)?;
            sync_folders.sort_by_key(|folder| folder.kind != "inbox");
            db::reconcile_folders(&mut c, &a.id, &sync_folders)?;
            if let Some(name) = mailbox {
                if !sync_folders.iter().any(|f| mailbox_matches(name, &f.name)) {
                    return Err("Папка больше недоступна на сервере. Обновите список папок".into());
                }
            }
            for crate::model::Mailbox {
                name: folder, kind, ..
            } in sync_folders
            {
                if mailbox.is_some_and(|name| !mailbox_matches(name, &folder)) {
                    continue;
                }
                let mb = s.select(&folder).map_err(imap_error)?;
                let validity = mb
                    .uid_validity
                    .ok_or("IMAP: сервер не сообщил UIDVALIDITY")?;
                let server_uids: BTreeSet<u32> = s
                    .uid_search("UNDELETED")
                    .map_err(imap_error)?
                    .into_iter()
                    .collect();
                let cached = db::folder_messages(&c, &a.id, &folder)?
                    .into_iter()
                    .map(|message| CachedUid {
                        id: message.id,
                        uid: message.uid,
                        uid_validity: message.uid_validity,
                    })
                    .collect::<Vec<_>>();
                let plan = folder_sync_plan(
                    validity,
                    db::folder_validity(&c, &a.id, &folder)?,
                    &server_uids,
                    &cached,
                );
                let mut sizes = HashMap::new();
                for chunk in plan.new_uids.chunks(SYNC_BATCH_SIZE) {
                    let meta = s
                        .uid_fetch(uid_set(chunk), "(UID RFC822.SIZE)")
                        .map_err(imap_error)?;
                    for fetch in meta.iter() {
                        if let (Some(uid), Some(size)) = (fetch.uid, fetch.size) {
                            sizes.insert(uid, size);
                        }
                    }
                }
                let new_uids = plan
                    .new_uids
                    .into_iter()
                    .filter(|uid| sizes.get(uid).is_some_and(|size| *size <= 25 * 1024 * 1024))
                    .collect::<Vec<_>>();
                new_total += new_uids.len();
                prepared.push(PreparedFolder {
                    folder,
                    kind,
                    validity,
                    new_uids,
                    retained_uids: plan.retained_uids,
                    remove_ids: plan.remove_ids,
                    total: server_uids.len(),
                });
            }
            let mut loaded = 0;
            on_progress(SyncProgress {
                loaded,
                total: Some(new_total),
            });
            for plan in prepared {
                let mb = s.select(&plan.folder).map_err(imap_error)?;
                if mb.uid_validity != Some(plan.validity) {
                    return Err(
                        "IMAP: UIDVALIDITY изменился во время синхронизации. Повторите обновление"
                            .into(),
                    );
                }
                let tx = c.transaction().map_err(db::err)?;
                for id in &plan.remove_ids {
                    db::remove_message(&tx, id)?;
                }
                tx.execute(
                    "INSERT INTO folders VALUES(?1,?2,?3,?4) ON CONFLICT(account_id,name) DO UPDATE SET kind=excluded.kind, validity=excluded.validity",
                    rusqlite::params![a.id, plan.folder, plan.kind, plan.validity],
                )
                .map_err(db::err)?;
                tx.commit().map_err(db::err)?;

                let initial_end = plan.new_uids.len().min(INITIAL_SYNC_LIMIT);
                let chunks = plan.new_uids[..initial_end]
                    .chunks(SYNC_BATCH_SIZE)
                    .chain(plan.new_uids[initial_end..].chunks(SYNC_BATCH_SIZE));
                for chunk in chunks {
                    let fetched = s
                        .uid_fetch(uid_set(chunk), "(UID FLAGS INTERNALDATE BODY.PEEK[])")
                        .map_err(imap_error)?;
                    let mut messages = Vec::new();
                    for f in fetched.iter() {
                        if let (Some(uid), Some(body)) = (f.uid, f.body()) {
                            let mut m =
                                parse(body, a, &plan.folder, &plan.kind, uid, plan.validity)?;
                            m.read = f
                                .flags()
                                .iter()
                                .any(|f| matches!(f, imap::types::Flag::Seen));
                            m.starred = f
                                .flags()
                                .iter()
                                .any(|f| matches!(f, imap::types::Flag::Flagged));
                            if m.date == 0 {
                                m.date = f.internal_date().map(|d| d.timestamp()).unwrap_or(0)
                            }
                            messages.push(m);
                        }
                    }
                    let tx = c.transaction().map_err(db::err)?;
                    for m in messages {
                        db::save_message(&tx, &m)?;
                        loaded += 1;
                    }
                    tx.commit().map_err(db::err)?;
                    on_progress(SyncProgress {
                        loaded,
                        total: Some(new_total),
                    });
                }

                let unread = s.uid_search("UNSEEN UNDELETED").map_err(imap_error)?.len();
                let tx = c.transaction().map_err(db::err)?;
                db::save_folder_count(&tx, &a.id, &plan.folder, unread, plan.total)?;
                for chunk in plan.retained_uids.chunks(SYNC_BATCH_SIZE) {
                    let flags = s
                        .uid_fetch(uid_set(chunk), "(UID FLAGS)")
                        .map_err(imap_error)?;
                    for f in flags.iter() {
                        if let Some(uid) = f.uid {
                            let id = format!("{}:{}:{}:{}", a.id, plan.folder, plan.validity, uid);
                            if let Ok(mut m) = db::message(&tx, &id) {
                                m.kind = plan.kind.clone();
                                m.read = f
                                    .flags()
                                    .iter()
                                    .any(|f| matches!(f, imap::types::Flag::Seen));
                                m.starred = f
                                    .flags()
                                    .iter()
                                    .any(|f| matches!(f, imap::types::Flag::Flagged));
                                db::save_message(&tx, &m)?;
                            }
                        }
                    }
                }
                tx.commit().map_err(db::err)?;
            }
            if let Some(current) = mailbox {
                // shortcut: rotate two older folder counters per targeted sync, use push notifications if tighter freshness is needed.
                for name in db::stale_folder_counts(&c, &a.id, current)? {
                    if mailbox_matches(current, &name) {
                        continue;
                    }
                    let _ = refresh_folder_count(s, &c, &a.id, &name);
                }
            }
            Ok(format!("Загружено новых писем: {loaded}"))
        }
        Job::MarkRead(path, requested, inbox_only) => {
            let mut c = db::open(path)?;
            let mut mailboxes = folders(s, &a.imap.host)?;
            db::reconcile_folders(&mut c, &a.id, &mailboxes)?;
            mailboxes.sort_by_key(|folder| folder.name != "INBOX");
            let mut visited = Vec::<String>::new();
            let mut errors = Vec::new();
            for folder in mailboxes {
                if requested.is_some_and(|name| !mailbox_matches(name, &folder.name))
                    || (inbox_only && folder.kind != "inbox")
                    || visited
                        .iter()
                        .any(|name| mailbox_matches(name, &folder.name))
                {
                    continue;
                }
                visited.push(folder.name.clone());
                if let Err(error) = mark_mailbox_read(s, &mut c, &a.id, &folder.name) {
                    errors.push(format!("{}: {error}", folder.display_name));
                }
            }
            if requested.is_some() && visited.is_empty() {
                return Err("Папка больше недоступна на сервере".into());
            }
            if let Some(name) = requested {
                refresh_gmail_inbox(s, &c, a, name);
            }
            if !errors.is_empty() {
                return Err(errors.join("; "));
            }
            Ok("Готово".into())
        }
        Job::Action(path, id, action) => {
            let mut c = db::open(path)?;
            let mut m = db::message(&c, id)?;
            let mb = s.select(&m.folder).map_err(imap_error)?;
            if mb.uid_validity != Some(m.uid_validity) {
                return Err("Папка изменилась на сервере. Обновите почту".into());
            }
            let uid = m.uid.to_string();
            if action == "delete" {
                if m.kind == "trash" {
                    return Err(
                        "Письмо уже в корзине. Окончательное удаление выполняется в веб-почте"
                            .into(),
                    );
                }
                let fs = folders(s, &a.imap.host)?;
                let trash = fs
                    .iter()
                    .find(|f| f.kind == "trash")
                    .map(|f| f.name.clone())
                    .unwrap_or("Trash".into());
                if !fs.iter().any(|f| f.name == trash) {
                    s.create(&trash).map_err(imap_error)?;
                }
                let caps = s.capabilities().map_err(imap_error)?;
                if caps.has_str("MOVE") {
                    s.uid_mv(&uid, &trash).map_err(imap_error)?;
                } else {
                    s.uid_copy(&uid, &trash).map_err(imap_error)?;
                    s.uid_store(&uid, "+FLAGS.SILENT (\\Deleted)")
                        .map_err(imap_error)?;
                    if caps.has_str("UIDPLUS") {
                        s.uid_expunge(&uid).map_err(imap_error)?;
                    }
                }
                let tx = c.transaction().map_err(db::err)?;
                db::remove_message(&tx, id)?;
                tx.commit().map_err(db::err)?;
            } else {
                let flag = match action {
                    "read" => "+FLAGS.SILENT (\\Seen)",
                    "unread" => "-FLAGS.SILENT (\\Seen)",
                    "star" => "+FLAGS.SILENT (\\Flagged)",
                    "unstar" => "-FLAGS.SILENT (\\Flagged)",
                    _ => return Err("Неизвестное действие".into()),
                };
                s.uid_store(uid, flag).map_err(imap_error)?;
                match action {
                    "read" => m.read = true,
                    "unread" => m.read = false,
                    "star" => m.starred = true,
                    _ => m.starred = false,
                }
                let tx = c.transaction().map_err(db::err)?;
                db::save_message(&tx, &m)?;
                tx.commit().map_err(db::err)?;
            }
            if matches!(action, "read" | "unread" | "delete") {
                match s.uid_search("UNSEEN UNDELETED") {
                    Ok(unseen) => {
                        let total = mb.exists.saturating_sub(u32::from(action == "delete"));
                        db::save_folder_count(&c, &a.id, &m.folder, unseen.len(), total as usize)?;
                    }
                    Err(_) => db::forget_folder_count(&c, &a.id, &m.folder)?,
                }
                refresh_gmail_inbox(s, &c, a, &m.folder);
            }
            Ok("Готово".into())
        }
        Job::Append(raw) => {
            let fs = folders(s, &a.imap.host)?;
            let sent = fs
                .iter()
                .find(|f| f.kind == "sent")
                .map(|f| f.name.clone())
                .unwrap_or("Sent".into());
            if !fs.iter().any(|f| f.name == sent) {
                s.create(&sent).map_err(imap_error)?;
            }
            s.append_with_flags(&sent, raw, &[imap::types::Flag::Seen])
                .map_err(imap_error)?;
            Ok("".into())
        }
    }
}
pub fn parse(
    raw: &[u8],
    a: &Account,
    folder: &str,
    kind: &str,
    uid: u32,
    validity: u32,
) -> Result<Message> {
    let p = mailparse::parse_mail(raw).map_err(|_| "Не удалось разобрать письмо")?;
    let h = |key| p.headers.get_first_value(key).unwrap_or_default();
    let from = h("From");
    let (name, email) = mailparse::addrparse(&from)
        .ok()
        .and_then(|list| list.extract_single_info())
        .map(|x| (x.display_name.unwrap_or_else(|| x.addr.clone()), x.addr))
        .unwrap_or((from.clone(), from));
    let mut m = Message {
        id: format!("{}:{}:{}:{}", a.id, folder, validity, uid),
        account_id: a.id.clone(),
        folder: folder.into(),
        kind: kind.into(),
        uid,
        uid_validity: validity,
        sender: name,
        sender_email: email,
        to: h("To"),
        cc: h("Cc"),
        reply_to: h("Reply-To"),
        subject: h("Subject"),
        text: String::new(),
        html: String::new(),
        date: mailparse::dateparse(&h("Date")).unwrap_or(0),
        read: false,
        starred: false,
        attachments: vec![],
        message_id: h("Message-ID"),
        references: h("References"),
    };
    walk(&p, &mut m)?;
    if m.text.is_empty() {
        m.text = html_text(&m.html);
    }
    Ok(m)
}
pub(crate) fn html_text(html: &str) -> String {
    let mut inside = false;
    html.chars()
        .filter_map(|c| match c {
            '<' => {
                inside = true;
                Some(' ')
            }
            '>' => {
                inside = false;
                None
            }
            _ if !inside => Some(c),
            _ => None,
        })
        .collect()
}
fn walk(p: &ParsedMail, m: &mut Message) -> Result<()> {
    let disposition = p.get_content_disposition();
    let filename = disposition
        .params
        .get("filename")
        .or_else(|| p.ctype.params.get("name"));
    if filename.is_some()
        || matches!(
            disposition.disposition,
            mailparse::DispositionType::Attachment
        )
    {
        let data = p
            .get_body_raw()
            .map_err(|_| "Не удалось прочитать вложение")?;
        m.attachments.push(Attachment {
            name: filename.cloned().unwrap_or("attachment.bin".into()),
            mime: p.ctype.mimetype.clone(),
            size: data.len(),
            data: STANDARD.encode(data),
        });
    } else if !p.subparts.is_empty() {
        for part in &p.subparts {
            walk(part, m)?;
        }
    } else if p.ctype.mimetype == "text/plain" {
        m.text.push_str(
            &p.get_body()
                .map_err(|_| "Не удалось прочитать текст письма")?,
        );
    } else if p.ctype.mimetype == "text/html" {
        m.html.push_str(
            &p.get_body()
                .map_err(|_| "Не удалось прочитать HTML письма")?,
        );
    }
    Ok(())
}
pub(super) fn smtp(a: &Account, p: &str) -> Result<SmtpTransport> {
    let b = match a.smtp.security {
        Security::Tls => SmtpTransport::relay(&a.smtp.host).map_err(|_| "SMTP: ошибка TLS")?,
        Security::Starttls => {
            SmtpTransport::starttls_relay(&a.smtp.host).map_err(|_| "SMTP: ошибка STARTTLS")?
        }
        Security::None => SmtpTransport::builder_dangerous(&a.smtp.host),
    };
    let login = if a.same_credentials {
        &a.imap.login
    } else {
        &a.smtp.login
    };
    let b = if matches!(a.auth, AuthMethod::Oauth { .. }) {
        b.authentication(vec![Mechanism::Xoauth2])
    } else {
        b
    };
    Ok(b.port(a.smtp.port)
        .timeout(Some(TIMEOUT))
        .credentials(Credentials::new(login.clone(), p.into()))
        .build())
}
pub fn test_smtp(a: &Account, p: &str) -> Result<()> {
    if smtp(a, p)?.test_connection().map_err(|e| {
        if e.is_permanent() {
            match &a.auth {
                AuthMethod::Oauth { provider } => crate::oauth::reauth_message(provider),
                AuthMethod::Password => {
                    "SMTP авторизация отклонена. Проверьте пароль приложения".into()
                }
            }
        } else {
            "Не удалось подключиться к SMTP. Проверьте сеть, сервер и TLS".into()
        }
    })? {
        Ok(())
    } else {
        Err("SMTP: сервер отклонил подключение".into())
    }
}
fn addresses(s: &str) -> Result<Vec<Mailbox>> {
    if s.trim().is_empty() {
        return Ok(vec![]);
    }
    let parsed = s
        .replace(';', ",")
        .parse::<lettre::message::Mailboxes>()
        .map_err(|_| "Некорректный адрес получателя")?;
    Ok(parsed.into_iter().collect())
}
pub(super) fn build_message(a: &Account, d: &Compose) -> Result<lettre::Message> {
    let recipients = addresses(&d.to)?;
    if recipients.is_empty() {
        return Err("Добавьте получателя".into());
    }
    if d.attachments.iter().map(|a| a.size).sum::<usize>() > 20 * 1024 * 1024 {
        return Err("Общий размер вложений превышает 20 МБ".into());
    }
    let mut builder = lettre::Message::builder()
        .from(Mailbox::new(
            Some(a.sender_name.clone()),
            a.email
                .parse()
                .map_err(|_| "Некорректный email отправителя")?,
        ))
        .subject(&d.subject);
    for r in recipients {
        builder = builder.to(r)
    }
    for r in addresses(&d.cc)? {
        builder = builder.cc(r)
    }
    if !d.in_reply_to.is_empty() {
        builder = builder.in_reply_to(d.in_reply_to.clone())
    }
    if !d.references.is_empty() {
        builder = builder.references(d.references.clone())
    }
    let mut parts = MultiPart::mixed().singlepart(SinglePart::plain(d.body.clone()));
    let mut decoded_size = 0usize;
    for item in &d.attachments {
        let bytes = STANDARD
            .decode(&item.data)
            .map_err(|_| "Повреждено вложение")?;
        decoded_size += bytes.len();
        if decoded_size > 20 * 1024 * 1024 {
            return Err("Общий размер вложений превышает 20 МБ".into());
        }
        parts = parts.singlepart(
            MailAttachment::new(item.name.clone()).body(
                bytes,
                item.mime
                    .parse()
                    .unwrap_or(ContentType::parse("application/octet-stream").unwrap()),
            ),
        )
    }
    let message = builder
        .multipart(parts)
        .map_err(|_| "Проверьте поля письма: не удалось сформировать сообщение")?;
    Ok(message)
}
pub fn send(a: &Account, d: &Compose) -> Result<String> {
    let message = build_message(a, d)?;
    let p = crate::oauth::credential(a, if a.same_credentials { "imap" } else { "smtp" })?;
    smtp(a,&p)?.send(&message).map_err(|_|"SMTP: отправка не подтверждена. Проверьте папку «Отправленные» перед повтором; затем сеть, пароль и получателей")?;
    // Providers such as Gmail already file SMTP messages in Sent.
    if a.smtp.host.to_lowercase() != "smtp.gmail.com" {
        let saved = crate::oauth::credential(a, "imap")
            .and_then(|p| run(a, &p, Job::Append(&message.formatted())));
        if saved.is_err() {
            return Ok("Письмо отправлено. Копию не удалось сохранить в «Отправленные»; не отправляйте письмо повторно.".into());
        }
    }
    Ok("Письмо отправлено".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imap_network_and_authentication_failures_are_distinct() {
        use std::io::ErrorKind;
        for (kind, expected) in [
            (ErrorKind::NetworkUnreachable, OFFLINE),
            (ErrorKind::TimedOut, TIMEOUT_ERROR),
            (ErrorKind::ConnectionRefused, SERVER),
        ] {
            let error = imap::Error::Io(kind.into());
            assert!(!authentication_rejected(&error));
            assert_eq!(imap_error(error), expected);
        }
        let unavailable =
            imap::Error::No("[UNAVAILABLE] Authentication failed: try again later".into());
        assert!(!authentication_rejected(&unavailable));
        assert_eq!(imap_error(unavailable), SERVER);
        assert!(!authentication_rejected(&imap::Error::No(
            "Try later".into()
        )));
        assert!(authentication_rejected(&imap::Error::No(
            "[AUTHENTICATIONFAILED] Invalid credentials".into()
        )));
    }
    fn cached(id: &str, uid: u32, uid_validity: u32) -> CachedUid {
        CachedUid {
            id: id.into(),
            uid,
            uid_validity,
        }
    }
    #[test]
    fn incremental_sync_cached_uid_skips_body_fetch() {
        let plan = folder_sync_plan(42, Some(42), &BTreeSet::from([7]), &[cached("7", 7, 42)]);
        assert!(plan.new_uids.is_empty());
        assert_eq!(plan.retained_uids, vec![7]);
        assert!(plan.remove_ids.is_empty());
    }
    #[test]
    fn incremental_sync_new_uid_schedules_body_fetch() {
        let plan = folder_sync_plan(42, Some(42), &BTreeSet::from([7, 8]), &[cached("7", 7, 42)]);
        assert_eq!(plan.new_uids, vec![8]);
        assert_eq!(plan.retained_uids, vec![7]);
    }
    #[test]
    fn incremental_sync_deleted_uid_is_removed() {
        let plan = folder_sync_plan(
            42,
            Some(42),
            &BTreeSet::from([8]),
            &[cached("7", 7, 42), cached("8", 8, 42)],
        );
        assert_eq!(plan.remove_ids, vec!["7"]);
        assert_eq!(plan.retained_uids, vec![8]);
    }
    #[test]
    fn incremental_sync_uidvalidity_change_schedules_resync() {
        let plan = folder_sync_plan(
            42,
            Some(41),
            &BTreeSet::from([7, 8]),
            &[cached("old-7", 7, 41)],
        );
        assert!(plan.validity_changed);
        assert_eq!(plan.new_uids, vec![8, 7]);
        assert!(plan.retained_uids.is_empty());
        assert_eq!(plan.remove_ids, vec!["old-7"]);
    }
    #[test]
    fn xoauth_payload() {
        use imap::Authenticator;
        let auth = Xoauth {
            login: "me@example.test",
            token: "synthetic-token",
        };
        assert_eq!(
            auth.process(b""),
            "user=me@example.test\x01auth=Bearer synthetic-token\x01\x01"
        );
        assert_eq!(auth.process(b"auth error"), "");
    }
    #[test]
    fn mapping() {
        let role =
            |name, flag, host| special_use(name, &[imap::types::NameAttribute::from(flag)], host);
        assert_eq!(role("Inbox", "", ""), Some("inbox"));
        assert_eq!(role("Incoming", "\\Inbox", ""), Some("inbox"));
        assert_eq!(role("Корзина", "\\sEnT", ""), Some("sent"));
        assert_eq!(role("Projects", "\\Unsent", ""), None);
        assert_eq!(role("Junk", "\\Spam", "IMAP.MAIL.RU"), Some("spam"));
        assert_eq!(role("Junk", "\\Spam", "imap.example.org"), None);
        assert_eq!(
            fallback_folder_kind("&BCEEPwQwBDw-", "imap.mail.ru"),
            "spam"
        );
        assert_eq!(fallback_folder_kind("Входящие", "imap.mail.ru"), "inbox");
        assert_eq!(
            fallback_folder_kind("Входящие", "imap.example.org"),
            "other"
        );
        assert_eq!(fallback_folder_kind("Deleted Items", ""), "trash");
        assert_eq!(fallback_folder_kind("Projects/Sent", ""), "other");
        assert_eq!(
            fallback_folder_kind("[Gmail]/Sent Mail", "imap.gmail.com"),
            "sent"
        );
        assert_eq!(
            fallback_folder_kind("[Gmail]/All Mail", "imap.gmail.com"),
            "other"
        );
        assert_eq!(
            mailbox_display_name("&BCAEMAQxBD4EQgQw-/2026"),
            "Работа/2026"
        );
        assert_eq!(mailbox_display_name("Work &- Home"), "Work & Home");
        assert_eq!(mailbox_display_name("Работа.Проект"), "Работа.Проект");
    }
    #[test]
    fn mime_parsing() {
        let p=mailparse::parse_mail(b"Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello\r\n--x\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=test.txt\r\nContent-Transfer-Encoding: base64\r\n\r\naGk=\r\n--x--").unwrap();
        assert_eq!(p.subparts.len(), 2);
        assert_eq!(p.subparts[0].get_body().unwrap(), "Hello");
        assert_eq!(p.subparts[1].get_body_raw().unwrap(), b"hi");
        assert!(addresses("bad address").is_err());
        assert_eq!(
            addresses("one@example.org; two@example.org").unwrap().len(),
            2
        );
    }
}
