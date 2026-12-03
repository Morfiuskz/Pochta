import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { MessageDetail } from "./types";

export default function MessageHeader({
  message,
  account,
  folder,
}: {
  message: MessageDetail;
  account?: string;
  folder?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const name = message.sender.trim();
  const email = message.senderEmail.trim();
  const sender = name || email || "Отправитель не указан";
  const fullSender =
    name && email && name.toLowerCase() !== email.toLowerCase()
      ? `${name} <${email}>`
      : sender;
  const recipient = message.to.trim() || "Получатель не указан";
  const outgoing = message.kind === "sent" || message.kind === "drafts";
  const compactEmail = outgoing ? message.recipient?.email.trim() || "" : email;
  const compactName =
    (outgoing ? message.recipient?.first.trim() : name) || compactEmail;
  const participant =
    compactName || (outgoing ? "Получатель не указан" : sender);
  const emailLine =
    compactEmail && compactName.toLowerCase() !== compactEmail.toLowerCase()
      ? `${outgoing ? "Кому" : "От кого"}: ${compactEmail}`
      : "";
  const date = new Date(message.date * 1000);
  const fields = [
    ["От", fullSender],
    ["Кому", recipient],
    ["Копия", message.cc],
    ["Ответить на", message.replyTo],
    ["Аккаунт", account],
    ["Папка", folder],
  ];

  return (
    <header className={`message-header${expanded ? " expanded" : ""}`}>
      <h2 title={message.subject || undefined}>
        {message.subject || "Без темы"}
      </h2>
      <div className="message-heading-meta">
        {!expanded && (
          <div className="message-people">
            <strong title={participant}>{participant}</strong>
            {emailLine && <small title={emailLine}>{emailLine}</small>}
          </div>
        )}
        <time dateTime={date.toISOString()}>
          {date.toLocaleString("ru-RU", {
            day: "numeric",
            month: "long",
            hour: "2-digit",
            minute: "2-digit",
          })}
        </time>
        <button
          type="button"
          className="icon-button message-details-toggle"
          aria-label={
            expanded
              ? "Свернуть сведения о письме"
              : "Показать сведения о письме"
          }
          aria-expanded={expanded}
          aria-controls={detailsId}
          title={expanded ? "Свернуть сведения" : "Сведения о письме"}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={16} />
        </button>
      </div>
      <dl id={detailsId} className="message-details" hidden={!expanded}>
        {expanded &&
          fields
            .filter(([, value]) => value)
            .map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
      </dl>
    </header>
  );
}
