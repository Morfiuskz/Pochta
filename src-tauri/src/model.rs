use serde::{Deserialize, Serialize};
pub type Result<T> = std::result::Result<T, String>;
#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Security {
    Tls,
    Starttls,
    None,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Server {
    pub host: String,
    pub port: u16,
    pub login: String,
    pub security: Security,
}
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(tag = "method", rename_all = "lowercase")]
pub enum AuthMethod {
    #[default]
    Password,
    Oauth {
        provider: String,
    },
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    #[serde(default)]
    pub auth: AuthMethod,
    pub id: String,
    pub name: String,
    pub sender_name: String,
    pub email: String,
    pub imap: Server,
    pub smtp: Server,
    pub same_credentials: bool,
    pub is_default: bool,
    pub enabled: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub account: Account,
    pub password: String,
    pub smtp_password: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Attachment {
    pub name: String,
    pub mime: String,
    pub size: usize,
    pub data: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub account_id: String,
    pub folder: String,
    pub kind: String,
    pub uid: u32,
    pub uid_validity: u32,
    pub sender: String,
    pub sender_email: String,
    pub to: String,
    pub cc: String,
    pub reply_to: String,
    pub subject: String,
    pub text: String,
    pub html: String,
    pub date: i64,
    pub read: bool,
    pub starred: bool,
    pub attachments: Vec<Attachment>,
    pub message_id: String,
    pub references: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub account_id: String,
    pub kind: String,
    pub folder: String,
    pub sender: String,
    pub sender_email: String,
    pub recipient: Option<RecipientLabel>,
    pub subject: String,
    pub snippet: String,
    pub date: i64,
    pub read: bool,
    pub starred: bool,
    pub has_attachments: bool,
}
impl From<Message> for Summary {
    fn from(m: Message) -> Self {
        Self {
            recipient: matches!(m.kind.as_str(), "sent" | "drafts")
                .then(|| recipient_label(&m.to, &m.cc))
                .flatten(),
            id: m.id,
            account_id: m.account_id,
            kind: m.kind,
            folder: m.folder,
            sender: m.sender,
            sender_email: m.sender_email,
            subject: m.subject,
            snippet: m
                .text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(160)
                .collect(),
            date: m.date,
            read: m.read,
            starred: m.starred,
            has_attachments: !m.attachments.is_empty(),
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Compose {
    pub id: String,
    pub account_id: String,
    pub to: String,
    pub cc: String,
    pub subject: String,
    pub body: String,
    pub attachments: Vec<Attachment>,
    pub in_reply_to: String,
    pub references: String,
}
#[derive(Serialize)]
pub struct RecipientLabel {
    pub first: String,
    pub email: String,
    pub others: usize,
}

#[derive(Serialize)]
pub struct MessageDetail {
    #[serde(flatten)]
    pub message: Message,
    pub recipient: Option<RecipientLabel>,
}

impl From<Message> for MessageDetail {
    fn from(message: Message) -> Self {
        let recipient = matches!(message.kind.as_str(), "sent" | "drafts")
            .then(|| recipient_label(&message.to, &message.cc))
            .flatten();
        Self { message, recipient }
    }
}

fn recipient_label(to: &str, cc: &str) -> Option<RecipientLabel> {
    use mailparse::MailAddr;

    let mut recipients = [to, cc]
        .into_iter()
        .filter_map(|header| mailparse::addrparse(header).ok())
        .flat_map(|addresses| addresses.into_inner())
        .flat_map(|address| match address {
            MailAddr::Single(item) => vec![item],
            MailAddr::Group(group) => group.addrs,
        });
    let first = recipients.next()?;
    Some(RecipientLabel {
        first: first
            .display_name
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| first.addr.clone()),
        email: first.addr,
        others: recipients.count(),
    })
}

#[derive(Serialize)]
pub struct DraftSummary {
    #[serde(flatten)]
    pub draft: Compose,
    pub recipient: Option<RecipientLabel>,
}

impl From<Compose> for DraftSummary {
    fn from(draft: Compose) -> Self {
        // The compose form accepts semicolons as address separators, as does SMTP submission.
        let recipient = recipient_label(&draft.to.replace(';', ","), &draft.cc.replace(';', ","));
        Self { draft, recipient }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    #[serde(default)]
    pub mailbox: String,
    pub account_id: String,
    pub folder: String,
    pub filter: String,
    pub search: String,
}
pub fn validate(a: &Account) -> Result<()> {
    if let AuthMethod::Oauth { provider } = &a.auth {
        crate::oauth::validate_account(a, provider)?;
    }
    a.email
        .parse::<lettre::Address>()
        .map_err(|_| "Укажите корректный email".to_string())?;
    if a.sender_name.contains(['\r', '\n']) {
        return Err("Некорректное имя отправителя".into());
    }
    for s in [&a.imap, &a.smtp] {
        if s.host.trim().is_empty()
            || s.host.contains(['/', '\r', '\n', ' ', ':'])
            || s.port == 0
            || s.login.trim().is_empty()
        {
            return Err("Проверьте сервер, порт и логин IMAP/SMTP".into());
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recipient_label_reads_rfc_address_lists() {
        let label = recipient_label(
            "\"Smith, Jane\" <jane@example.org>, Team: a@example.org, b@example.org;",
            "c@example.org",
        )
        .unwrap();
        assert_eq!(label.first, "Smith, Jane");
        assert_eq!(label.email, "jane@example.org");
        assert_eq!(label.others, 3);
        let label = recipient_label("", "other@example.org").unwrap();
        assert_eq!(label.first, "other@example.org");
        assert_eq!(label.others, 0);
        assert!(recipient_label("", "").is_none());
    }
    #[test]
    fn config_and_validation() {
        let mut a:Account=serde_json::from_str(r#"{"id":"1","name":"","senderName":"Me","email":"me@example.org","imap":{"host":"imap.example.org","port":993,"login":"me","security":"tls"},"smtp":{"host":"smtp.example.org","port":587,"login":"me","security":"starttls"},"sameCredentials":true,"isDefault":true,"enabled":true}"#).unwrap();
        assert!(matches!(a.auth, AuthMethod::Password));
        assert!(validate(&a).is_ok());
        a.auth = AuthMethod::Oauth {
            provider: "yandex".into(),
        };
        assert!(validate(&a).is_err()); // OAuth cannot send tokens to manual hosts.
        a.auth = AuthMethod::Password;
        a.email = "invalid".into();
        assert!(validate(&a).is_err());
        a.email = "me@example.org".into();
        a.imap.port = 0;
        assert!(validate(&a).is_err());
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Mailbox {
    pub name: String,
    pub display_name: String,
    pub kind: String,
    pub delimiter: Option<String>,
}
