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
