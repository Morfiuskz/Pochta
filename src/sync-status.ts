export function needsSignIn(method: string | undefined, error: string) {
  return (
    method === "oauth" &&
    (error.startsWith("Требуется повторный вход") ||
      error === "Войдите в Яндекс снова" ||
      error.startsWith("Повторите вход через провайдера") ||
      error.includes(". Повторите OAuth-вход") ||
      error === "OAuth-приложение изменилось. Повторите вход" ||
      error.startsWith("Пароль не найден в системном хранилище."))
  );
}

export const syncMessages = {
  offline: "Нет подключения к интернету",
  server: "Почтовый сервер недоступен",
  timeout: "Превышено время ожидания",
  auth: "Требуется повторная авторизация",
  tls: "Ошибка защищённого соединения",
  unknown: "Не удалось обновить почту",
} as const;

export type SyncIssue = keyof typeof syncMessages;

export function syncIssue(
  method: string | undefined,
  error: string,
): SyncIssue {
  if (
    needsSignIn(method, error) ||
    error.startsWith("Пароль не найден в системном хранилище.")
  )
    return "auth";
  return (
    (Object.keys(syncMessages) as SyncIssue[]).find(
      (issue) => syncMessages[issue] === error,
    ) ?? "unknown"
  );
}

export function isTemporary(issue: SyncIssue) {
  return issue === "offline" || issue === "server" || issue === "timeout";
}
