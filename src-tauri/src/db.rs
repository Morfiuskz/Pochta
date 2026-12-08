use crate::model::*;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;
use std::path::Path;
pub fn err(_: rusqlite::Error) -> String {
    "Не удалось прочитать или сохранить локальный кэш".into()
}
pub fn open(path: &Path) -> Result<Connection> {
    let c = Connection::open(path).map_err(err)?;
    c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS folders(account_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, validity INTEGER NOT NULL, PRIMARY KEY(account_id,name));
 CREATE TABLE IF NOT EXISTS folder_counts(account_id TEXT NOT NULL, name TEXT NOT NULL, unread INTEGER NOT NULL, total INTEGER NOT NULL, checked_at INTEGER NOT NULL, PRIMARY KEY(account_id,name), FOREIGN KEY(account_id,name) REFERENCES folders(account_id,name) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, folder TEXT NOT NULL, kind TEXT NOT NULL, date INTEGER NOT NULL, unread INTEGER NOT NULL, starred INTEGER NOT NULL, attachments INTEGER NOT NULL, search TEXT NOT NULL, data TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS messages_view ON messages(account_id,kind,date DESC);
 CREATE VIRTUAL TABLE IF NOT EXISTS message_search USING fts5(id UNINDEXED, text, tokenize='unicode61');
 CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, data TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS ui(key TEXT PRIMARY KEY, data TEXT NOT NULL);").map_err(err)?;
    Ok(c)
}
pub fn folder_counts(c: &Connection) -> Result<Vec<(String, String, usize, usize)>> {
    let mut q = c
        .prepare("SELECT account_id,name,unread,total FROM folder_counts")
        .map_err(err)?;
    let rows = q
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

pub fn save_folder_count(
    c: &Connection,
    account: &str,
    folder: &str,
    unread: usize,
    total: usize,
) -> Result<()> {
    c.execute(
        "INSERT OR REPLACE INTO folder_counts VALUES(?1,?2,?3,?4,unixepoch())",
        params![account, folder, unread, total],
    )
    .map_err(err)?;
    Ok(())
}
pub fn stale_folder_counts(c: &Connection, account: &str, current: &str) -> Result<Vec<String>> {
    let mut q = c.prepare("SELECT f.name FROM folders f LEFT JOIN folder_counts n USING(account_id,name)
        WHERE f.account_id=?1 AND f.name!=?2 AND (n.checked_at IS NULL OR n.checked_at <= unixepoch()-300)
        ORDER BY n.checked_at LIMIT 2").map_err(err)?;
    let rows = q
        .query_map(params![account, current], |row| row.get(0))
        .map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

pub fn forget_folder_count(c: &Connection, account: &str, folder: &str) -> Result<()> {
    c.execute(
        "DELETE FROM folder_counts WHERE account_id=?1 AND name=?2",
        params![account, folder],
    )
    .map_err(err)?;
    Ok(())
}

pub fn save_read(c: &Connection, id: &str, read: bool) -> Result<()> {
    c.execute(
        "UPDATE messages SET unread=?2,data=json_set(data,'$.read',json(?3)) WHERE id=?1",
        params![id, !read, if read { "true" } else { "false" }],
    )
    .map_err(err)?;
    Ok(())
}

pub fn reconcile_read(
    c: &Connection,
    account: &str,
    folder: &str,
    validity: u32,
    unseen: &std::collections::HashSet<u32>,
) -> Result<()> {
    let mut q = c.prepare("SELECT id, json_extract(data,'$.uid'), unread FROM messages WHERE account_id=?1 AND folder=?2 AND json_extract(data,'$.uidValidity')=?3").map_err(err)?;
    let rows = q
        .query_map(params![account, folder, validity], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, u32>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })
        .map_err(err)?;
    let cached = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    for (id, uid, unread) in cached {
        let still_unread = unseen.contains(&uid);
        if unread != still_unread {
            save_read(c, &id, !still_unread)?;
        }
    }
    Ok(())
}
pub fn accounts(c: &Connection) -> Result<Vec<Account>> {
    let mut q = c
        .prepare("SELECT data FROM accounts ORDER BY rowid")
        .map_err(err)?;
    let rows = q.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
    rows.map(|r| {
        serde_json::from_str(&r.map_err(err)?).map_err(|_| "Повреждены данные аккаунта".into())
    })
    .collect()
}
pub fn account(c: &Connection, id: &str) -> Result<Account> {
    accounts(c)?
        .into_iter()
        .find(|a| a.id == id)
        .ok_or("Аккаунт не найден".into())
}
pub fn save_account(c: &mut Connection, a: &Account) -> Result<()> {
    let tx = c.transaction().map_err(err)?;
    if a.is_default {
        for mut other in accounts(&tx)? {
            if other.id != a.id {
                other.is_default = false;
                tx.execute(
                    "UPDATE accounts SET data=?1 WHERE id=?2",
                    params![serde_json::to_string(&other).unwrap(), other.id],
                )
                .map_err(err)?;
            }
        }
    }
    tx.execute(
        "INSERT INTO accounts(id,data) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        params![a.id, serde_json::to_string(a).unwrap()],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(())
}
pub fn save_message(c: &Connection, m: &Message) -> Result<()> {
    let search = format!(
        "{} {} {} {} {} {}",
        m.sender, m.sender_email, m.to, m.cc, m.subject, m.text
    );
    c.execute(
        "INSERT OR REPLACE INTO messages VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            m.id,
            m.account_id,
            m.folder,
            m.kind,
            m.date,
            !m.read,
            m.starred,
            !m.attachments.is_empty(),
            search,
            serde_json::to_string(m).unwrap()
        ],
    )
    .map_err(err)?;
    c.execute("DELETE FROM message_search WHERE id=?1", [&m.id])
        .map_err(err)?;
    c.execute(
        "INSERT INTO message_search(id,text) VALUES(?1,?2)",
        params![m.id, search],
    )
    .map_err(err)?;
    Ok(())
}
pub fn message(c: &Connection, id: &str) -> Result<Message> {
    let s: String = c
        .query_row("SELECT data FROM messages WHERE id=?1", [id], |r| r.get(0))
        .map_err(err)?;
    serde_json::from_str(&s).map_err(|_| "Письмо повреждено".into())
}
pub fn folder_messages(c: &Connection, account_id: &str, folder: &str) -> Result<Vec<Message>> {
    let mut stmt = c
        .prepare("SELECT data FROM messages WHERE account_id=?1 AND folder=?2")
        .map_err(err)?;
    let rows = stmt
        .query_map(params![account_id, folder], |r| r.get::<_, String>(0))
        .map_err(err)?;
    rows.map(|row| {
        serde_json::from_str::<Message>(&row.map_err(err)?).map_err(|_| "Письмо повреждено".into())
    })
    .collect()
}
pub fn folder_validity(c: &Connection, account_id: &str, folder: &str) -> Result<Option<u32>> {
    match c.query_row(
        "SELECT validity FROM folders WHERE account_id=?1 AND name=?2",
        params![account_id, folder],
        |row| row.get(0),
    ) {
        Ok(validity) => Ok(Some(validity)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(error) => Err(err(error)),
    }
}
pub fn remove_message(c: &Connection, id: &str) -> Result<()> {
    c.execute("DELETE FROM messages WHERE id=?1", [id])
        .map_err(err)?;
    c.execute("DELETE FROM message_search WHERE id=?1", [id])
        .map_err(err)?;
    Ok(())
}
pub fn mailboxes(c: &Connection, account_id: &str) -> Result<Vec<Mailbox>> {
    let delimiters = c
        .query_row(
            "SELECT data FROM ui WHERE key=?1",
            [format!("mailbox-delimiters:{account_id}")],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(err)?
        .and_then(|data| serde_json::from_str::<HashMap<String, String>>(&data).ok())
        .unwrap_or_default();
    let mut q = c
        .prepare("SELECT name,kind FROM folders WHERE account_id=?1 ORDER BY name COLLATE NOCASE")
        .map_err(err)?;
    let rows = q
        .query_map([account_id], |r| {
            let name: String = r.get(0)?;
            Ok(Mailbox {
                display_name: crate::mail::mailbox_display_name(&name),
                delimiter: delimiters.get(&name).cloned(),
                name,
                kind: r.get(1)?,
            })
        })
        .map_err(err)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(err)
}
pub fn reconcile_folders(c: &mut Connection, account_id: &str, folders: &[Mailbox]) -> Result<()> {
    let existing = mailboxes(c, account_id)?;
    let tx = c.transaction().map_err(err)?;
    for old in existing {
        if !folders.iter().any(|folder| folder.name == old.name) {
            for m in folder_messages(&tx, account_id, &old.name)? {
                remove_message(&tx, &m.id)?;
            }
            tx.execute(
                "DELETE FROM folders WHERE account_id=?1 AND name=?2",
                params![account_id, old.name],
            )
            .map_err(err)?;
        }
    }
    for folder in folders {
        tx.execute("INSERT INTO folders VALUES(?1,?2,?3,0) ON CONFLICT(account_id,name) DO UPDATE SET kind=excluded.kind", params![account_id, folder.name, folder.kind]).map_err(err)?;
    }
    let delimiters: HashMap<_, _> = folders
        .iter()
        .filter_map(|folder| {
            folder
                .delimiter
                .as_ref()
                .map(|delimiter| (&folder.name, delimiter))
        })
        .collect();
    tx.execute(
        "INSERT OR REPLACE INTO ui VALUES(?1,?2)",
        params![
            format!("mailbox-delimiters:{account_id}"),
            serde_json::to_string(&delimiters).unwrap()
        ],
    )
    .map_err(err)?;
    tx.commit().map_err(err)
}
pub fn list(c: &Connection, q: Query) -> Result<Vec<Summary>> {
    let fts = q
        .search
        .split_whitespace()
        .filter(|s| !s.is_empty())
        .map(|s| format!("\"{}\"*", s.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" AND ");
    let mut stmt=c.prepare("SELECT m.data FROM messages m JOIN accounts a ON m.account_id=a.id WHERE json_extract(a.data,'$.enabled')=1 AND (?1='' OR m.account_id=?1) AND (?6='' OR (m.account_id=?1 AND m.folder=?6)) AND (?6!='' OR (?1='' AND ?4!='') OR (?2='all' AND m.kind='inbox') OR (?2='starred' AND m.starred=1) OR m.kind=?2) AND (?3!='unread' OR m.unread=1) AND (?3!='attachments' OR m.attachments=1) AND (?4='' OR m.id IN (SELECT id FROM message_search WHERE message_search MATCH ?5)) ORDER BY m.date DESC LIMIT 1000").map_err(err)?;
    let rows = stmt
        .query_map(
            params![
                q.account_id,
                q.folder,
                q.filter,
                q.search,
                if fts.is_empty() { "\"\"" } else { &fts },
                q.mailbox
            ],
            |r| r.get::<_, String>(0),
        )
        .map_err(err)?;
    rows.map(|r| {
        serde_json::from_str::<Message>(&r.map_err(err)?)
            .map(Summary::from)
            .map_err(|_| "Письмо повреждено".into())
    })
    .collect()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persistence_search_and_unicode() {
        let mut c = open(Path::new(":memory:")).unwrap();
        let a = Account {
            auth: AuthMethod::Password,
            id: "a".into(),
            name: "Work".into(),
            sender_name: "".into(),
            email: "me@example.org".into(),
            imap: Server {
                host: "imap.example.org".into(),
                port: 993,
                login: "me".into(),
                security: Security::Tls,
            },
            smtp: Server {
                host: "smtp.example.org".into(),
                port: 587,
                login: "me".into(),
                security: Security::Starttls,
            },
            same_credentials: true,
            is_default: true,
            enabled: true,
        };
        save_account(&mut c, &a).unwrap();
        let mut second = a.clone();
        second.id = "b".into();
        save_account(&mut c, &second).unwrap();
        let mut renamed = a.clone();
        renamed.name = "Renamed".into();
        save_account(&mut c, &renamed).unwrap();
        let saved = accounts(&c).unwrap();
        assert_eq!(
            saved.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["a", "b"]
        );
        assert_eq!(saved.iter().filter(|a| a.is_default).count(), 1);
        assert_eq!(saved[0].email, a.email);
        assert_eq!(saved[0].imap.login, a.imap.login);

        let m = Message {
            id: "m".into(),
            account_id: "a".into(),
            folder: "INBOX".into(),
            kind: "inbox".into(),
            uid: 1,
            uid_validity: 1,
            sender: "Иван".into(),
            sender_email: "ivan@example.org".into(),
            to: a.email,
            cc: "".into(),
            reply_to: "".into(),
            subject: "Договор проекта".into(),
            text: "Проверка поиска".into(),
            html: "".into(),
            date: 1,
            read: false,
            starred: false,
            attachments: vec![],
            message_id: "".into(),
            references: "".into(),
        };
        save_message(&c, &m).unwrap();
        let query = |s: &str| Query {
            account_id: "".into(),
            folder: "all".into(),
            mailbox: String::new(),
            filter: "all".into(),
            search: s.into(),
        };
        assert_eq!(list(&c, query("догов")).unwrap().len(), 1);
        assert_eq!(list(&c, query("missing")).unwrap().len(), 0);
        let mut custom = m.clone();
        custom.id = "custom".into();
        custom.folder = "Работа.Проект".into();
        custom.kind = "other".into();
        save_message(&c, &custom).unwrap();
        let mut selected_folder = query("");
        selected_folder.account_id = a.id.clone();
        selected_folder.mailbox = custom.folder.clone();
        assert_eq!(list(&c, selected_folder).unwrap()[0].id, "custom");
        assert_eq!(list(&c, query("")).unwrap().len(), 1); // custom never leaks into INBOX
        reconcile_folders(
            &mut c,
            &a.id,
            &[Mailbox {
                name: custom.folder.clone(),
                display_name: custom.folder.clone(),
                kind: "other".into(),
                delimiter: Some(".".into()),
            }],
        )
        .unwrap();
        assert_eq!(mailboxes(&c, &a.id).unwrap()[0].display_name, custom.folder);
        assert_eq!(
            mailboxes(&c, &a.id).unwrap()[0].delimiter.as_deref(),
            Some(".")
        );
        reconcile_folders(&mut c, &a.id, &[]).unwrap();
        assert!(message(&c, "custom").is_err());

        assert_eq!(list(&c, query("")).unwrap().len(), 1);
        assert!(list(&c, query("\" OR *")).is_ok());
        assert_eq!(message(&c, "m").unwrap().subject, "Договор проекта");
        remove_message(&c, "m").unwrap();
        assert!(list(&c, query("")).unwrap().is_empty());
    }
}
