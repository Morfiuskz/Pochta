# Технические решения

- Tauri 2 вместо Electron: native webview и Rust services. React без глобального state framework; простые компоненты и команды.
- Preset iCloud использует SMTP 587/STARTTLS по [документации Apple](https://support.apple.com/en-ie/102525); все параметры можно изменить вручную.
- Системный keyring обязателен. Ошибка vault останавливает сохранение; секреты не уходят в SQLite/config/log.
- TLS валидирует сертификат и hostname; STARTTLS обязателен, без downgrade. None доступен по требованию спецификации и подписан предупреждением в форме.
- SQLite FTS5 unicode61 для локального поиска; приставочный поиск слов, включая кириллицу. Не поиск ещё не загруженной серверной почты.
- Все selectable IMAP mailboxes включаются в sync. SPECIAL-USE имеет приоритет перед точным fallback по имени; custom folders сохраняют kind=other. Исходное wire-имя используется для SELECT и cache key, modified UTF-7 декодируется только для UI. Существующие таблицы folders/messages используются без миграции. Управление папками на сервере не добавляется.
- Первичная синхронизация ограничена 200 письмами на папку и 25 МБ на письмо. Нет silent mark-as-read при sync. Флаги ранее загруженных сообщений обновляются отдельно.
- Стандартные и пользовательские папки показаны под своими аккаунтами в одной области прокрутки. Стандартные IMAP-папки объединены с соответствующими пунктами навигации, а «Помеченные» работает в пределах аккаунта.
- Delete: UID MOVE при поддержке; иначе UID COPY + Deleted и точечный UID EXPUNGE при UIDPLUS. Никогда не выполняется общий EXPUNGE, затрагивающий чужие удаления.
- SMTP acceptance считается отправкой. Ошибка последующего IMAP APPEND возвращает предупреждение об уже отправленном письме, не предложение повторить отправку. Для smtp.gmail.com APPEND пропущен, поскольку провайдер сохраняет копию сам; другие провайдеры могут создавать дубликат в Sent.
- Локальные drafts не синхронизируются на сервер. Отправка в plain text с MIME-вложениями, чтение HTML/text. Никакого WYSIWYG-редактора.
- Ссылки в письме не активны в MVP; внешние картинки только по кнопке. Нестандартные inline CID-картинки могут не отображаться.
- Фиксируются package-lock.json и Cargo.lock. Windows NSIS installer собирается в CI без подписи и публикации релиза.

Официальные справочники: [Tauri capabilities](https://v2.tauri.app/security/capabilities/), [IMAP Session](https://docs.rs/imap/2.4.1/imap/struct.Session.html), [lettre SMTP](https://docs.rs/lettre/latest/lettre/transport/smtp/index.html), [keyring](https://docs.rs/keyring/3.6.3/keyring/).

- Пользовательское имя — «Почта»; внутренние package/crate/identifier сохранены для совместимости данных и vault. Логотип-конверт не менялся.
- Discovery: локальные presets → HTTPS Thunderbird ISPDB → явная ручная форма. Не используем эвристику imap/smtp + домен и не добавляем DNS/discovery framework. Свой домен Яндекс 360 можно связать с preset вручную.
- OAuth — отдельный метод, не пароль под другим названием. Яндекс: PKCE без встроенного client secret; Mail: официальный confidential exchange через broker владельца. Google/Microsoft только подготовлены в модели. POP3 отключён с пометкой «позже». См. [настройку и официальные источники](OAUTH.md).
