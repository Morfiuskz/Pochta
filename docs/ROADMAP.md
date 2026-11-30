# Roadmap

Готово в текущей ветке: деревья аккаунтов со стандартными и пользовательскими папками вместо глобальных разделов. Общая прокрутка оставляет больше места папкам при небольшой высоте окна.

## Public Release v0.1.0

- [x] Выполнить Windows production build v0.1.0.
- [ ] Вручную проверить установку, первый запуск, обновление/удаление и предупреждение SmartScreen.
- [x] Создать GitHub Release `v0.1.0` и приложить Windows installer.
- [ ] Подготовить скриншоты интерфейса и добавить их в `docs/screenshots/`.

<!-- TODO: добавить реальные скриншоты для публичной страницы проекта; не добавлять broken image references. -->

- [ ] Выполнить финальный README pass после появления release URL и изображений.
- [ ] Опубликовать Privacy Policy и Terms на `morfius.ru` до Google production verification.
- [ ] Перевести Google OAuth app из Testing в In Production, когда публичный релиз будет готов.
- [ ] Пройти Google verification для Gmail scope, если она требуется для выбранного сценария публикации.
- [ ] Рассмотреть code signing Windows installer после первого релиза.
- [ ] Подготовить анонс для GitHub и Reddit.

## После v0.1.0

1. Подгрузка старых писем и pagination без увеличения initial sync.
2. Microsoft OAuth для Outlook/Office 365.
3. Улучшение MIME/CID edge cases.
4. IMAP IDLE/push и более эффективная инкрементальная синхронизация.
5. Опциональная подпись installer и безопасный механизм обновлений.

Проект остаётся почтовым клиентом: календарь, задачи, AI и несвязанные сервисы не входят в ближайший scope.

## v0.1.1

- [x] Пользовательские и вложенные IMAP-папки, Unicode, отдельный incremental sync.
- [x] Вложения перед телом письма.
- [x] Прямое действие повторного OAuth-входа.
- [x] Tag workflow: Windows NSIS + GitHub Release + SHA256SUMS.
- [x] Успешная CI-сборка и публикация [v0.1.1](https://github.com/Morfiuskz/Pochta/releases/tag/v0.1.1).
- [ ] Live-проверка Gmail labels, Яндекс/Mail custom folders и custom-domain сервера; обновление v0.1.0 → v0.1.1 на Windows.
