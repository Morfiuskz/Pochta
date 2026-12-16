//! Real loopback sockets exercise the same IMAP and SMTP clients as the desktop app.
//! All identities, passwords and messages here are synthetic test fixtures.
use crate::{db, mail, model::*};
use lettre::Transport;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
    time::Duration,
};
fn account(port: u16) -> Account {
    Account {
        auth: AuthMethod::Password,
        id: "fixture".into(),
        name: "Test".into(),
        sender_name: "Local Test".into(),
        email: "me@example.test".into(),
        imap: Server {
            host: "127.0.0.1".into(),
            port,
            login: "fixture".into(),
            security: Security::None,
        },
        smtp: Server {
            host: "127.0.0.1".into(),
            port,
            login: "fixture".into(),
            security: Security::None,
        },
        same_credentials: true,
        is_default: true,
        enabled: true,
    }
}
#[test]
fn plain_mime_preview_preserves_punctuation_and_unicode() {
    let raw = "Content-Type: text/plain; charset=UTF-8\r\n\r\n**Привет**,  Оля! 🐈‍⬛\r\n2 * 3 < 7 &amp; 9. [Подробности](https://example.org/a?track=123)";
    let m = mail::parse(raw.as_bytes(), &account(0), "INBOX", "inbox", 1, 1).unwrap();
    assert!(m.text.starts_with("**Привет**"));
    assert_eq!(
        Summary::from(m).snippet,
        "Привет, Оля! 🐈‍⬛ 2 * 3 < 7 & 9. Подробности"
    );
}

#[test]
fn html_mime_preview_contains_visible_text_and_link_labels() {
    let raw = "Content-Type: text/html; charset=UTF-8\r\n\r\n<head><title>Title</title></head><body><style>p{color:red}</style><div style='display: none !important'>Hidden</div><p>За<b>каз</b>&nbsp;готов &#x1F4E6;</p><script>tracking()</script><img src='https://example.org/pixel'><p><a href='https://example.org/123'>Открыть</a> &laquo;заказ&raquo;.</p>";
    let m = mail::parse(raw.as_bytes(), &account(0), "INBOX", "inbox", 1, 1).unwrap();
    assert_eq!(Summary::from(m).snippet, "Заказ готов 📦 Открыть «заказ».");
}

#[test]
fn multipart_preview_uses_cached_html_instead_of_plain_placeholder() {
    let raw = "Content-Type: multipart/alternative; boundary=alt\r\n\r\n--alt\r\nContent-Type: text/plain\r\n\r\nPlease use an HTML-capable email client.\r\n--alt\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>R=C3=A9sum=C3=A9 &amp; agenda</p>\r\n--alt--";
    let mut c = db::open(std::path::Path::new(":memory:")).unwrap();
    let a = account(0);
    db::save_account(&mut c, &a).unwrap();
    let m = mail::parse(raw.as_bytes(), &a, "INBOX", "inbox", 1, 1).unwrap();
    db::save_message(&c, &m).unwrap();
    let query = Query {
        account_id: a.id,
        folder: "inbox".into(),
        mailbox: String::new(),
        filter: String::new(),
        search: String::new(),
    };
    assert_eq!(db::list(&c, query).unwrap()[0].snippet, "Résumé & agenda");
    assert_eq!(db::message(&c, &m.id).unwrap().text, m.text);
    assert_eq!(db::message(&c, &m.id).unwrap().html, m.html);
}

#[test]
fn imap_sync_flags_delete_and_empty_folder() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let a = account(listener.local_addr().unwrap().port());
    let server = thread::spawn(move || {
        let mut commands = Vec::new();
        for session in 0..7 {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            socket.write_all(b"* OK fixture ready\r\n").unwrap();
            let mut empty = false;
            let mut seen = session == 4 || session == 6;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 {
                    break;
                }
                let (tag, cmd) = line.trim_end().split_once(' ').unwrap();
                commands.push(cmd.to_string());
                let raw="From: Sender <sender@example.test>\r\nTo: me@example.test\r\nSubject: Local fixture\r\nMessage-ID: <fixture@example.test>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello from IMAP";
                let response = if cmd.starts_with("LOGIN ") {
                    format!("{tag} OK logged in\r\n")
                } else if cmd.starts_with("LIST ") {
                    format!("* LIST () \"/\" \"INBOX\"\r\n* LIST (\\Trash) \"/\" \"Trash\"\r\n* LIST () \".\" \"Projects.2026\"\r\n* LIST (\\Noselect) \".\" \"Projects\"\r\n{tag} OK list\r\n")
                } else if cmd.starts_with("SELECT ") {
                    empty =
                        cmd.contains("Trash") || (session == 2 && cmd.contains("Projects.2026"));
                    if session == 1 || session == 2 {
                        assert!(
                            cmd.contains("Projects.2026"),
                            "target sync must select only the requested mailbox"
                        );
                    }
                    format!("* FLAGS (\\Seen \\Flagged \\Deleted)\r\n* {} EXISTS\r\n* OK [UIDVALIDITY 42] valid\r\n{tag} OK selected\r\n",if empty{0}else{1})
                } else if cmd.starts_with("UID SEARCH") {
                    format!(
                        "* SEARCH{}\r\n{tag} OK search\r\n",
                        if empty || (cmd.contains("UNSEEN") && seen) {
                            ""
                        } else {
                            " 7"
                        }
                    )
                } else if cmd.starts_with("STATUS ") {
                    assert!(cmd.contains("INBOX"));
                    format!("* STATUS INBOX (UNSEEN 7 MESSAGES 900)\r\n{tag} OK status\r\n")
                } else if cmd.contains("RFC822.SIZE") {
                    format!(
                        "* 1 FETCH (UID 7 FLAGS () RFC822.SIZE {})\r\n{tag} OK fetch\r\n",
                        raw.len()
                    )
                } else if cmd.contains("BODY.PEEK[]") {
                    format!(
                        "* 1 FETCH (UID 7 FLAGS () BODY[] {{{}}}\r\n{raw})\r\n{tag} OK fetched\r\n",
                        raw.len()
                    )
                } else if cmd.starts_with("UID FETCH") {
                    assert!(!empty, "must not fetch an empty folder");
                    format!("* 1 FETCH (UID 7 FLAGS (\\Seen \\Flagged))\r\n{tag} OK flags\r\n")
                } else if cmd.starts_with("UID STORE") {
                    if cmd.contains("\\Seen") {
                        seen = cmd.contains("+FLAGS");
                    }
                    format!("{tag} OK stored\r\n")
                } else if cmd == "CAPABILITY" {
                    format!("* CAPABILITY IMAP4rev1 MOVE UIDPLUS\r\n{tag} OK capabilities\r\n")
                } else if cmd.starts_with("UID MOVE") {
                    empty = true;
                    format!("{tag} OK moved\r\n")
                } else if cmd == "LOGOUT" {
                    socket
                        .write_all(format!("* BYE\r\n{tag} OK bye\r\n").as_bytes())
                        .unwrap();
                    break;
                } else {
                    panic!("Unexpected IMAP command")
                };
                socket.write_all(response.as_bytes()).unwrap();
            }
        }
        commands
    });
    let path = std::env::temp_dir().join(format!("morfius-test-{}.db", uuid::Uuid::new_v4()));
    let mut c = db::open(&path).unwrap();
    db::save_account(&mut c, &a).unwrap();
    let progress = |_| {};
    mail::run(
        &a,
        "fixture-password",
        mail::Job::Sync(&path, &progress, None),
    )
    .unwrap();
    let custom_id = "fixture:Projects.2026:42:7";
    assert_eq!(db::message(&c, custom_id).unwrap().kind, "other");
    assert!(db::mailboxes(&c, &a.id)
        .unwrap()
        .iter()
        .any(|m| m.name == "Projects.2026"));
    let mut old_cached = db::message(&c, custom_id).unwrap();
    old_cached.kind = "sent".into(); // repair legacy name-based classification without a body fetch
    db::save_message(&c, &old_cached).unwrap();
    c.execute(
        "UPDATE folder_counts SET checked_at=0 WHERE name='INBOX'",
        [],
    )
    .unwrap();
    mail::run(
        &a,
        "fixture-password",
        mail::Job::Sync(&path, &progress, Some("Projects.2026")),
    )
    .unwrap();
    let custom = db::message(&c, custom_id).unwrap();
    assert!(custom.read && custom.starred);
    assert_eq!(custom.kind, "other");
    assert!(db::folder_counts(&c)
        .unwrap()
        .contains(&(a.id.clone(), "INBOX".into(), 7, 900)));
    mail::run(
        &a,
        "fixture-password",
        mail::Job::Sync(&path, &progress, Some("Projects.2026")),
    )
    .unwrap();
    assert!(db::message(&c, custom_id).is_err());
    let id = "fixture:INBOX:42:7";
    let m = db::message(&c, id).unwrap();
    assert_eq!(m.text, "Hello from IMAP");
    assert!(!m.read);
    for (action, read) in [("read", true), ("unread", false)] {
        mail::run(&a, "fixture-password", mail::Job::Action(&path, id, action)).unwrap();
        assert_eq!(db::message(&c, id).unwrap().read, read);
        assert!(db::folder_counts(&c).unwrap().contains(&(
            a.id.clone(),
            "INBOX".into(),
            usize::from(!read),
            1
        )));
    }
    mail::run(&a, "fixture-password", mail::Job::Action(&path, id, "star")).unwrap();
    assert!(db::message(&c, id).unwrap().starred);
    mail::run(
        &a,
        "fixture-password",
        mail::Job::Action(&path, id, "delete"),
    )
    .unwrap();
    assert!(db::message(&c, id).is_err());
    let commands = server.join().unwrap();
    assert!(commands.iter().any(|c| c.starts_with("UID MOVE")));
    assert!(!commands.iter().any(|c| c == "EXPUNGE"));
    assert_eq!(
        commands
            .iter()
            .filter(|c| c.contains("BODY.PEEK[]"))
            .count(),
        2,
        "cached bodies must not download again"
    );
    drop(c);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn bulk_read_continues_after_an_account_fails() {
    let accounts = ["a@example.test", "b@example.test"].map(|email| {
        let mut a = account(1);
        a.email = email.into();
        a
    });
    let mut checked = Vec::new();
    let errors = super::mark_read_accounts(accounts.to_vec(), |a| {
        checked.push(a.email.clone());
        if a.email.starts_with('a') {
            Err("IMAP unavailable".into())
        } else {
            Ok("OK".into())
        }
    });
    assert_eq!(checked, ["a@example.test", "b@example.test"]);
    assert_eq!(errors, ["a@example.test: IMAP unavailable"]);
}

#[test]
fn imap_bulk_read_targets_server_uids_and_keeps_successful_folders() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let a = account(listener.local_addr().unwrap().port());
    let server = thread::spawn(move || {
        let mut stores = Vec::new();
        for session in 0..3 {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            socket.write_all(b"* OK ready\r\n").unwrap();
            let mut reader = BufReader::new(socket.try_clone().unwrap());
            let mut selected = String::new();
            let mut seen = false;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 {
                    break;
                }
                let (tag, cmd) = line.trim_end().split_once(' ').unwrap();
                let response = if cmd.starts_with("LOGIN ") {
                    format!("{tag} OK logged in\r\n")
                } else if cmd.starts_with("LIST ") {
                    format!("* LIST () \"/\" \"Inbox\"\r\n* LIST () \"/\" \"INBOX\"\r\n* LIST (\\Sent) \"/\" \"Sent\"\r\n{tag} OK listed\r\n")
                } else if let Some(raw) = cmd.strip_prefix("SELECT ") {
                    selected = raw.trim_matches('"').to_string();
                    seen = false;
                    format!("* 2 EXISTS\r\n* OK [UIDVALIDITY 42] valid\r\n{tag} OK selected\r\n")
                } else if cmd == "UID SEARCH UNSEEN UNDELETED" {
                    format!(
                        "* SEARCH{}\r\n{tag} OK search\r\n",
                        if seen { "" } else { " 7 99" }
                    )
                } else if cmd.starts_with("UID STORE") {
                    assert_eq!(cmd, "UID STORE 7,99 +FLAGS.SILENT (\\Seen)");
                    stores.push((session, selected.clone()));
                    if session == 1 && selected == "Sent" {
                        format!("{tag} NO denied\r\n")
                    } else {
                        seen = true;
                        format!("{tag} OK stored\r\n")
                    }
                } else if cmd == "LOGOUT" {
                    socket
                        .write_all(format!("* BYE\r\n{tag} OK bye\r\n").as_bytes())
                        .unwrap();
                    break;
                } else {
                    panic!("Unexpected IMAP command: {cmd}");
                };
                socket.write_all(response.as_bytes()).unwrap();
            }
        }
        stores
    });
    let path = std::env::temp_dir().join(format!("morfius-test-{}.db", uuid::Uuid::new_v4()));
    let c = db::open(&path).unwrap();
    let run = |mailbox, inbox| {
        mail::run(
            &a,
            "fixture-password",
            mail::Job::MarkRead(&path, mailbox, inbox),
        )
    };
    assert!(run(Some("Sent"), false).is_ok());
    assert!(run(None, false).unwrap_err().starts_with("Sent:"));
    assert!(db::folder_counts(&c)
        .unwrap()
        .contains(&(a.id.clone(), "Sent".into(), 2, 2)));
    assert!(run(None, true).is_ok());
    assert!(db::folder_counts(&c)
        .unwrap()
        .contains(&(a.id.clone(), "INBOX".into(), 0, 2)));
    assert_eq!(
        server.join().unwrap(),
        [
            (0, "Sent".into()),
            (1, "INBOX".into()),
            (1, "Sent".into()),
            (2, "INBOX".into())
        ]
    );
    drop(c);
    std::fs::remove_file(path).unwrap();
}
#[test]
fn smtp_transmits_mime_and_reply_headers() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let a = account(listener.local_addr().unwrap().port());
    let server = thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut reader = BufReader::new(socket.try_clone().unwrap());
        socket
            .write_all(b"220 localhost ESMTP fixture\r\n")
            .unwrap();
        let mut captured = String::new();
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap() == 0 {
                break;
            }
            if line.starts_with("EHLO") {
                socket
                    .write_all(b"250-localhost\r\n250 AUTH PLAIN\r\n")
                    .unwrap()
            } else if line.starts_with("AUTH") {
                socket
                    .write_all(b"235 Authentication successful\r\n")
                    .unwrap()
            } else if line.starts_with("MAIL FROM") || line.starts_with("RCPT TO") {
                socket.write_all(b"250 OK\r\n").unwrap()
            } else if line == "DATA\r\n" {
                socket.write_all(b"354 End with dot\r\n").unwrap();
                loop {
                    let mut data = String::new();
                    reader.read_line(&mut data).unwrap();
                    if data == ".\r\n" {
                        break;
                    }
                    captured.push_str(&data)
                }
                socket.write_all(b"250 Queued\r\n").unwrap();
                break;
            } else {
                panic!("Unexpected SMTP command")
            }
        }
        captured
    });
    let draft = Compose {
        id: "fixture".into(),
        account_id: a.id.clone(),
        to: "recipient@example.test".into(),
        cc: "copy@example.test".into(),
        subject: "Re: Local fixture".into(),
        body: "SMTP fixture body".into(),
        attachments: vec![Attachment {
            name: "sample.txt".into(),
            mime: "text/plain".into(),
            size: 2,
            data: "aGk=".into(),
        }],
        in_reply_to: "<previous@example.test>".into(),
        references: "<previous@example.test>".into(),
    };
    let message = mail::build_message(&a, &draft).unwrap();
    mail::smtp(&a, "fixture-password")
        .unwrap()
        .send(&message)
        .unwrap();
    let captured = server.join().unwrap();
    assert!(captured.contains("In-Reply-To: <previous@example.test>"));
    assert!(captured.contains("sample.txt"));
    assert!(captured.contains("recipient@example.test"));
    assert!(captured.contains("SMTP fixture body"));
    assert!(!captured.contains("fixture-password"));
}
