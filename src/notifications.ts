import {
  isPermissionGranted,
  requestPermission,
  sendNotification,
} from "@tauri-apps/plugin-notification";

export async function notifyNewMail(account: string, count: number) {
  if (count < 1) return;
  const granted =
    (await isPermissionGranted()) || (await requestPermission()) === "granted";
  if (granted)
    sendNotification({
      title: "Почта",
      body: `${account}: ${count} ${count === 1 ? "новое письмо" : "новых писем"}`,
    });
}
