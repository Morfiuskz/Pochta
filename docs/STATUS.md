# Статус проекта

Дата: 2026-11-28. v0.1.0 опубликован. Опубликован выпуск [**v0.1.1**](https://github.com/Morfiuskz/Pochta/releases/tag/v0.1.1); Windows CI и tag/release workflow успешны. Основная среда разработки и ручного тестирования — Windows 10/11.

## Работает сейчас

- Несколько аккаунтов с отдельными деревьями папок в боковой панели. Стандартные разделы и вложенные IMAP-папки прокручиваются вместе в одной области.
- IMAP/SMTP, MIME, отправка, Reply/Reply All и вложения.
- Серверные read/unread, star и перенос в корзину.
- Локальный SQLite-кэш, FTS5 search и локальные черновики.
- Progressive incremental sync: первая пачка до 50 новых писем сразу отдаётся в UI, фоновая догрузка продолжается до лимита 200. Повторный sync сравнивает UID/UIDVALIDITY, загружает body только новых писем, отдельно обновляет Seen/Flagged и удаляет исчезнувшие на сервере UID.
- Локальная сортировка писем по дате и отправителю.
- Трёхколоночный тёмный UI, draggable-разделители с сохранением размеров и custom dropdowns.
- Очистка HTML, sandboxed viewer и блокировка remote images по умолчанию.
- Пароли и OAuth-токены хранятся в системном credential storage, а не в SQLite или React state.

## Провайдеры и OAuth

- **Яндекс:** OAuth Authorization Code + PKCE/state, loopback callback и IMAP/SMTP XOAUTH2 работают.
- **Google/Gmail:** Desktop OAuth + PKCE/state, refresh и IMAP/SMTP XOAUTH2 реализованы и live-проверены. Google OAuth app пока работает в режиме Testing для добавленных Test users.
- **Mail.ru:** OAuth + PKCE/state, refresh и IMAP/SMTP XOAUTH2 реализованы и live-проверены через stateless HTTPS broker.
- **Mail broker:** развёрнут через Coolify/Traefik на `https://oauth.morfius.ru`; desktop endpoint — `https://oauth.morfius.ru/mail/token`. Broker не хранит письма или пользовательские токены.
- **VK WorkSpace/custom domains:** используется app-password/manual fallback, пока применимость Mail OAuth официально не подтверждена.
- **iCloud и другие совместимые IMAP/SMTP-провайдеры:** ISPDB/manual setup и пароль приложения, где это поддерживает провайдер.
- **Outlook/Microsoft:** пока не реализован; требуется Microsoft OAuth.

Подробности: [OAUTH.md](OAUTH.md).

## Проверено

- Яндекс, Google и Mail.ru OAuth flows live-проверены, включая получение authorization code, token exchange и почтовую OAuth-аутентификацию.
- Mail broker работает по HTTPS в production-развёртывании Coolify/Traefik.
- Progressive sync показывает прогресс и постепенно обновляет список писем.
- Текущие UI-улучшения работают: сортировка, custom dropdowns, выбор аккаунта только в sidebar и сохраняемые размеры колонок.
- Временная ошибка IMAP отображается у конкретного аккаунта с действием «Повторить»; кэш остаётся доступен, а синхронизация других аккаунтов продолжается.
- Windows NSIS build поддерживается; installer должен распространяться через GitHub Releases, а не через Git.

## Windows production build v0.1.0

25 сентября 2026 года production build успешно прошёл на Windows: `npm run typecheck`, `npm run build`, `cargo check --manifest-path src-tauri/Cargo.toml --locked` и `npm run tauri build` завершились без ошибок.

- Installer: `src-tauri\target\release\bundle\nsis\Почта_0.1.0_x64-setup.exe`.
- Размер: 4 052 345 байт (3,86 МиБ).
- SHA-256: `5DE40967251B0CC7085C2EB8AAF6DCC498F7FF4B75E83D866FD29E20DBADEF89`.
- Windows metadata: Product Name и File Description — «Почта», File Version — `0.1.0`.
- Installer не подписан, как и запланировано для первого релиза.
- Rust предупредил о future incompatibility зависимости `imap-proto 0.10.2`; также linker сообщил о штатном создании import library. Сборку эти предупреждения не прервали.

GitHub Release v0.1.0 опубликован. До публикации installer нужно вручную проверить на чистой Windows 10/11 x64: установку и SmartScreen, имя/иконку/ярлыки, первый и повторный запуск, сохранение данных и credentials с identifier `com.morfius.mail`, OAuth Яндекс/Google/Mail.ru, IMAP sync, SMTP send, вложения, обновление поверх прежней установки и удаление приложения.

## Ограничения v0.1.0

- До 200 последних писем на папку за проход; подгрузки более старой почты пока нет.
- Письма больше 25 МБ пропускаются; отправляемые вложения ограничены суммарно 20 МБ.
- Поиск работает по локальному кэшу и возвращает до 1000 результатов.
- Нет push/IDLE, thread grouping, редактирования серверных drafts и окончательного удаления.
- Кэш писем не имеет дополнительного шифрования поверх защиты ОС.
- Google scope `https://mail.google.com/` требует подготовки публичного consent и проверки требований verification.
- Windows installer без цифровой подписи.

## v0.1.1

- Получение всех selectable IMAP-папок, включая пользовательские/вложенные; SPECIAL-USE в приоритете, modified UTF-7/Unicode отображается в UI. Папки доступны под выбранным аккаунтом.
- Выбор папки открывает локальный кэш соответствующего аккаунта. Ручное обновление пользовательской папки использует её исходный путь IMAP и прежний incremental sync. Состояние раскрытия деревьев и последняя папка сохраняются между запусками.
- Вложения показаны после metadata и перед телом письма; save dialog/MIME/security не менялись.
- Для OAuth-аккаунтов есть «Войти снова» в меню и прямое действие у ошибки; после успеха ошибка очищается и запускается sync.
- Версия desktop metadata 0.1.1, identifier и keyring service com.morfius.mail сохранены. Миграция БД и намеренное удаление данных/credentials не выполняются. Обновление installer поверх v0.1.0 пока не проверено вручную.
- Workflow: обычный main/PR CI и отдельная публикация при tag v*._._ после Windows checks/build; NSIS EXE + SHA256SUMS.txt.
- Локальная validation успешна: frontend typecheck/lint/build, 5 Vitest; Rust fmt/check/Clippy, 14 тестов (включая incremental/custom mailbox fixture). Windows CI и release успешны. Live-проверка custom folders у Gmail/Яндекс/Mail/custom-domain требует реальных аккаунтов; протокольные fixtures проверяют общий IMAP flow.

## Результат публикации v0.1.1

- Основа после fetch/fast-forward: `3d3fb537e6a3becc4f1c75ff85090cbb97b4271e`.
- Release commit/tag: `af4088dcf45c936edbf523ab41d6af13d19cfef4` / `v0.1.1`.
- [Windows CI main](https://github.com/Morfiuskz/Pochta/actions/runs/46121145974): успешно.
- [Windows tag build + GitHub Release](https://github.com/Morfiuskz/Pochta/actions/runs/46122861657): обе задачи успешны; frontend checks/build, Rust fmt/tests/Clippy, production NSIS, upload.
- Installer: [Pochta_0.1.1_x64-setup.exe](https://github.com/Morfiuskz/Pochta/releases/download/v0.1.1/Pochta_0.1.1_x64-setup.exe), 4 063 707 байт.
- [SHA256SUMS.txt](https://github.com/Morfiuskz/Pochta/releases/download/v0.1.1/SHA256SUMS.txt): `19ce693e7114f3cb5b6ea341574661ec53f72526ced37f4d9e5aa2394521be52`.
- Оба asset скачаны после публикации; SHA-256 локального installer совпадает с checksum и GitHub asset digest. Локальная копия: `artifacts/v0.1.1/` (исключена из Git).
- Native Windows install/upgrade и реальные custom folders разных провайдеров в этой MacBook-сессии не проверялись. Это остаётся ручным checklist, а не заявленным результатом CI.

## Windows-сборка с новой навигацией

- Макет проверен в Edge на тестовых данных при 1440×900, 1366×768 и 1080×700. Проверены прокрутка, меню, переключение аккаунтов и восстановление папки после перезагрузки.
- NSIS-сборка 0.1.1 прошла. Локальный комплект для ручной проверки находится в `artifacts/v0.1.1-sidebar/`.
- Опубликованный релиз v0.1.1 по-прежнему соответствует исходному тегу. Новый установщик ожидает проверки владельцем.

## Визуальная доводка

- В дереве аккаунтов убрана декоративная линия. Карточки писем получили нейтральный фон, мягкое наведение, спокойное выделение выбранного письма и отдельный индикатор клавиатурного фокуса.
- Публичный README описывает возможности опубликованного релиза и ведёт на последнюю сборку и GitHub Issues.
- Состояния карточек и прокрутка проверены в Edge на тестовых письмах при 1440×900, 1366×768 и 1080×700.

## v0.1.2

- При запуске приложение один раз проверяет GitHub Releases с таймаутом 5 секунд. Индикатор в футере предлагает открыть страницу более нового стабильного релиза с Windows-установщиком. Сетевые ошибки не прерывают запуск.
- Версия desktop-сборки — 0.1.2. Идентификатор приложения, хранилища и схема базы сохранены.

## Уведомления и синхронизация в текущей ветке

- Уведомления показываются по очереди. Успешные и информационные сообщения затухают через 4 и 5 секунд соответственно. Наведение приостанавливает таймер. Ошибки остаются до ручного закрытия.
- Кнопка рядом с аккаунтом обновляет его папки. Временную ошибку можно повторить, а для сбоя авторизации доступен повторный вход. Верхняя панель показывает общий прогресс и время последнего успешного обновления.
- После полной синхронизации при запуске приложение раз в пять минут обновляет входящие, в том числе при свёрнутом окне. После пропущенного интервала проверка возобновляется при доступной сети. При открытии папки с устаревшим кэшем она обновляется отдельно.

## v0.1.3

- Верхняя панель меняет высоту от 56 до 130 px. Высота сохраняется локально, двойной щелчок по разделителю возвращает 77 px.
- Цветная волна активна только во время синхронизации и учитывает настройку уменьшения движения. Заголовок папки, счётчик и сортировка выровнены по одной строке.
