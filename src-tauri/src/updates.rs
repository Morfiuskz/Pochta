use base64::{engine::general_purpose::STANDARD, Engine};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{ipc::Channel, Manager};
use tauri_plugin_updater::UpdaterExt;

const API: &str = "https://api.github.com/repos/Morfiuskz/Pochta/releases?per_page=100";
const RELEASE: &str = "https://github.com/Morfiuskz/Pochta/releases/tag/";
const DOWNLOAD: &str = "https://github.com/Morfiuskz/Pochta/releases/download/";

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    html_url: String,
    draft: bool,
    prerelease: bool,
    published_at: Option<String>,
    assets: Vec<Asset>,
    body: Option<String>,
}

#[derive(Deserialize)]
struct Asset {
    state: String,
    size: u64,
    name: String,
    browser_download_url: String,
}

#[derive(Serialize)]
pub(crate) struct Update {
    version: String,
    url: String,
    notes: Option<String>,
    manifest: Option<String>,
    installable: bool,
}

#[derive(Default)]
pub(crate) struct PendingUpdate {
    package: Mutex<Option<tauri_plugin_updater::Update>>,
    busy: AtomicBool,
}

pub(crate) struct Busy<'a>(&'a AtomicBool);

impl<'a> Busy<'a> {
    pub(crate) fn enter(flag: &'a AtomicBool) -> crate::model::Result<Self> {
        flag.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "Завершите текущую операцию и повторите попытку")?;
        Ok(Self(flag))
    }
}

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn stable_version(tag: &str) -> Option<Version> {
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).ok()?;
    version.pre.is_empty().then_some(version)
}

fn installer_names(version: &Version, os: &str, arch: &str) -> Vec<String> {
    match (os, arch) {
        ("windows", "x86_64") => vec![format!("Pochta_{version}_x64-setup.exe")],
        ("macos", "aarch64") => vec![
            format!("Pochta_{version}_universal.dmg"),
            format!("Pochta_{version}_aarch64.dmg"),
        ],
        ("macos", "x86_64") => vec![
            format!("Pochta_{version}_universal.dmg"),
            format!("Pochta_{version}_x64.dmg"),
        ],
        _ => Vec::new(),
    }
}

fn available(current: &Version, releases: Vec<Release>, os: &str, arch: &str) -> Option<Update> {
    releases
        .into_iter()
        .filter_map(|release| {
            let version = stable_version(&release.tag_name)?;
            let names = installer_names(&version, os, arch);
            if release.draft
                || release.prerelease
                || names.is_empty()
                || !version.cmp_precedence(current).is_gt()
                || release.html_url != format!("{RELEASE}{}", release.tag_name)
                || chrono::DateTime::parse_from_rfc3339(release.published_at.as_deref()?).is_err()
            {
                return None;
            }
            let asset = names.iter().find_map(|name| {
                let expected = format!("{DOWNLOAD}{}/{name}", release.tag_name);
                release.assets.iter().find(|asset| {
                    asset.name == *name
                        && asset.state == "uploaded"
                        && asset.size > 0
                        && asset.browser_download_url == expected
                })
            })?;
            let manifest = format!("{DOWNLOAD}{}/latest.json", release.tag_name);
            let manifest = release
                .assets
                .iter()
                .any(|asset| {
                    asset.name == "latest.json"
                        && asset.state == "uploaded"
                        && asset.size > 0
                        && asset.browser_download_url == manifest
                })
                .then_some(manifest);
            Some((
                version,
                asset.browser_download_url.clone(),
                release.body,
                manifest,
            ))
        })
        .max_by(|left, right| left.0.cmp_precedence(&right.0))
        .map(|(version, url, notes, manifest)| Update {
            version: version.to_string(),
            url,
            notes,
            manifest,
            installable: false,
        })
}

async fn fetch_update(current: &Version, endpoint: &str, os: &str, arch: &str) -> Option<Update> {
    let releases = reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Pochta-Update-Check")
        .build()
        .ok()?
        .get(endpoint)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .await
        .ok()?;
    available(current, releases, os, arch)
}

#[tauri::command]
pub(crate) async fn check_update(app: tauri::AppHandle) -> Option<Update> {
    let config = app.config().plugins.0.get("updater")?;
    let has_key = config
        .get("pubkey")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|key| !key.trim().is_empty());
    let state = app.state::<PendingUpdate>();
    let _busy = Busy::enter(&state.busy).ok()?;
    let test_channel = app.config().identifier == "com.morfius.mail.updateqa";
    if test_channel {
        return check_test_update(&app, &state).await;
    }
    let mut info = fetch_update(
        &app.package_info().version,
        API,
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
    .await?;
    if has_key {
        if let Some(endpoint) = info.manifest.take() {
            if let Some(package) =
                checked_package(&app, &endpoint, Some(info.version.clone()), None).await
            {
                info.installable = true;
                *state.package.lock().ok()? = Some(package);
            }
        }
    }
    Some(info)
}

const TEST_ORIGIN: &str = "https://localhost:18443/";

async fn check_test_update(app: &tauri::AppHandle, state: &PendingUpdate) -> Option<Update> {
    let ca = std::fs::read(std::env::var_os("POCHTA_QA_CA")?).ok()?;
    let ca = reqwest::Certificate::from_pem(&ca).ok()?;
    let package =
        checked_package(app, &format!("{TEST_ORIGIN}latest.json"), None, Some(ca)).await?;
    let info = Update {
        version: package.version.clone(),
        url: String::new(),
        notes: package.body.clone(),
        manifest: None,
        installable: true,
    };
    *state.package.lock().ok()? = Some(package);
    Some(info)
}

fn approved_package(version: &str, url: &str, test: bool) -> bool {
    let Some(version) = stable_version(version) else {
        return false;
    };
    match (std::env::consts::OS, test) {
        ("windows", false) => url == format!("{DOWNLOAD}v{version}/Pochta_{version}_x64-setup.exe"),
        ("macos", false) => {
            url == format!("{DOWNLOAD}v{version}/Pochta_{version}_universal.app.tar.gz")
        }
        ("windows", true) => url == format!("{TEST_ORIGIN}update.exe"),
        ("macos", true) => url == format!("{TEST_ORIGIN}update.app.tar.gz"),
        _ => false,
    }
}

async fn checked_package(
    app: &tauri::AppHandle,
    endpoint: &str,
    expected: Option<String>,
    ca: Option<reqwest::Certificate>,
) -> Option<tauri_plugin_updater::Update> {
    let test = ca.is_some();
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint.parse().ok()?])
        .ok()?
        .timeout(Duration::from_secs(3))
        .version_comparator(move |current, release| {
            release.version.pre.is_empty()
                && release.version.cmp_precedence(&current).is_gt()
                && expected
                    .as_ref()
                    .is_none_or(|version| release.version.to_string() == *version)
        })
        .configure_client(move |client| {
            let client = client.connect_timeout(Duration::from_secs(3)).redirect(
                reqwest::redirect::Policy::custom(|attempt| {
                    let url = attempt.url();
                    if attempt.previous().len() < 5
                        && url.scheme() == "https"
                        && matches!(
                            url.host_str(),
                            Some("github.com" | "release-assets.githubusercontent.com")
                        )
                    {
                        attempt.follow()
                    } else {
                        attempt.error("Unexpected update redirect")
                    }
                }),
            );
            match &ca {
                Some(ca) => client.add_root_certificate(ca.clone()),
                None => client,
            }
        })
        .build()
        .ok()?;
    let mut package = updater.check().await.ok()??;
    if package.signature.trim().is_empty()
        || !approved_package(&package.version, package.download_url.as_str(), test)
    {
        return None;
    }
    package.timeout = Some(Duration::from_secs(120));
    Some(package)
}

fn matches_signed_version(signature: &str, version: &str) -> bool {
    let Ok(decoded) = STANDARD.decode(signature) else {
        return false;
    };
    std::str::from_utf8(&decoded)
        .ok()
        .and_then(|signature| signature.lines().nth(2))
        .and_then(|line| line.strip_prefix("trusted comment: "))
        .and_then(|comment| comment.rsplit('\t').next())
        .and_then(|field| field.strip_prefix("version:"))
        == Some(version)
}

#[cfg(any(target_os = "macos", test))]
const MACOS_INSTALL_LOCATION: &str = "Приложение запущено из образа диска или защищённой временной папки. Переместите «Почту» в «Программы» через Finder и запустите её оттуда.";

#[cfg(any(target_os = "macos", test))]
fn is_translocated(executable: &std::path::Path) -> bool {
    executable
        .components()
        .any(|part| part.as_os_str() == "AppTranslocation")
}

fn installation_error(error: tauri_plugin_updater::Error) -> String {
    // Local diagnostics retain the real install error; no mail or credentials are logged.
    eprintln!("Pochta updater: installation failed: {error}");
    #[cfg(target_os = "macos")]
    if matches!(&error, tauri_plugin_updater::Error::Io(error) if error.raw_os_error() == Some(30))
    {
        return MACOS_INSTALL_LOCATION.into();
    }
    "Не удалось установить обновление. Проверьте права на запись или скачайте установщик вручную"
        .into()
}

#[tauri::command]
pub(crate) async fn install_update(
    app: tauri::AppHandle,
    version: String,
    progress: Channel<(u64, Option<u64>)>,
) -> crate::model::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let executable = tauri::utils::platform::current_exe()
            .map_err(|_| "Не удалось определить путь приложения")?;
        if is_translocated(&executable) {
            return Err(MACOS_INSTALL_LOCATION.into());
        }
    }
    let pending = app.state::<PendingUpdate>();
    let _busy = Busy::enter(&pending.busy)?;
    let package = pending
        .package
        .lock()
        .map_err(|_| "Перезапустите приложение")?
        .clone()
        .filter(|package| package.version == version)
        .ok_or("Подписанный пакет обновления недоступен")?;
    let mut loaded = 0_u64;
    let bytes = package
        .download(
            |chunk, total| {
                loaded += chunk as u64;
                let _ = progress.send((loaded, total));
            },
            || {},
        )
        .await
        .map_err(|error| match error {
            tauri_plugin_updater::Error::Minisign(_) => {
                "Подпись обновления не прошла проверку".to_string()
            }
            _ => "Не удалось скачать или проверить обновление. Проверьте сеть и повторите попытку"
                .into(),
        })?;

    // Tauri has verified the payload and trusted comment before returning the bytes.
    if !matches_signed_version(&package.signature, &version) {
        return Err("Версия в подписи пакета не совпадает с версией обновления".into());
    }
    let state = app.state::<super::State>().inner().clone();
    let restart = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _oauth = Busy::enter(&state.oauth_busy)?;
        let _mail = state
            .operations
            .lock()
            .map_err(|_| "Перезапустите приложение")?;
        package.install(bytes).map_err(installation_error)?;
        restart.restart();
    })
    .await
    .map_err(|_| "Установка прервана".to_string())?
}

#[tauri::command]
pub(crate) fn open_update_release(url: &str) -> crate::model::Result<()> {
    let trusted = url.strip_prefix(DOWNLOAD).and_then(|path| {
        let (tag, asset) = path.split_once('/')?;
        let version = stable_version(tag)?;
        installer_names(&version, std::env::consts::OS, std::env::consts::ARCH)
            .iter()
            .any(|name| name == asset)
            .then_some(())
    });
    if trusted.is_none() {
        return Err("Некорректная ссылка на обновление".into());
    }
    webbrowser::open(url).map_err(|_| "Не удалось открыть страницу обновления".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn detects_translocation_without_blocking_writable_install_locations() {
        use std::path::Path;
        assert!(MACOS_INSTALL_LOCATION.contains("Finder"));
        assert!(is_translocated(Path::new("/private/var/folders/example/T/AppTranslocation/id/d/Почта.app/Contents/MacOS/morfius-mail")));
        assert!(!is_translocated(Path::new(
            "/Applications/Почта.app/Contents/MacOS/morfius-mail"
        )));
        assert!(!is_translocated(Path::new(
            "/Volumes/WritableDisk/Почта.app/Contents/MacOS/morfius-mail"
        )));
        assert!(!is_translocated(Path::new(
            "/Applications/AppTranslocation Helper.app/Contents/MacOS/morfius-mail"
        )));
    }

    #[test]
    fn install_error_preserves_readonly_hint_and_permission_fallback() {
        #[cfg(target_os = "macos")]
        assert_eq!(
            installation_error(tauri_plugin_updater::Error::Io(
                std::io::Error::from_raw_os_error(30)
            )),
            MACOS_INSTALL_LOCATION
        );
        let error = tauri_plugin_updater::Error::Io(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "test permission denied",
        ));
        assert!(installation_error(error).contains("Проверьте права на запись"));
    }

    #[test]
    fn expects_the_release_version_in_the_verified_comment() {
        let signature = STANDARD.encode("untrusted comment: version:0.2.3\npayload\ntrusted comment: timestamp:1\tfile:update.exe\tversion:0.2.2\nsignature\n");
        assert!(matches_signed_version(&signature, "0.2.2"));
        assert!(!matches_signed_version(&signature, "0.2.3"));
        assert!(!matches_signed_version("invalid", "0.2.2"));
        assert!(!matches_signed_version(
            &STANDARD.encode("untrusted comment: version:0.2.2\npayload\ntrusted comment: timestamp:1\nsignature\n"),
            "0.2.2"
        ));
    }

    fn release(tag: &str, name: &str) -> serde_json::Value {
        json!({
            "tag_name": tag,
            "html_url": format!("{RELEASE}{tag}"),
            "draft": false, "prerelease": false, "published_at": "2026-12-01T00:00:00Z",
            "assets": [{
                "name": name, "state": "uploaded", "size": 1,
                "browser_download_url": format!("{DOWNLOAD}{tag}/{name}")
            }]
        })
    }

    fn asset(tag: &str, os: &str, arch: &str) -> serde_json::Value {
        let version = stable_version(tag).unwrap();
        release(tag, &installer_names(&version, os, arch)[0])
    }

    fn check(
        current: &str,
        payloads: Vec<serde_json::Value>,
        os: &str,
        arch: &str,
    ) -> Option<Update> {
        available(
            &Version::parse(current).unwrap(),
            serde_json::from_value(serde_json::Value::Array(payloads)).ok()?,
            os,
            arch,
        )
    }

    #[test]
    fn checks_semver_and_selects_newest_compatible_release() {
        assert!(check(
            "0.1.2",
            vec![asset("v0.1.2", "windows", "x86_64")],
            "windows",
            "x86_64"
        )
        .is_none());
        assert!(check(
            "0.1.2",
            vec![asset("v0.1.2+build.1", "windows", "x86_64")],
            "windows",
            "x86_64"
        )
        .is_none());
        assert!(check(
            "0.1.2",
            vec![asset("v0.1.1", "windows", "x86_64")],
            "windows",
            "x86_64"
        )
        .is_none());
        let update = check(
            "0.1.9",
            vec![
                asset("v0.2.0", "macos", "aarch64"),
                asset("v0.1.10", "windows", "x86_64"),
            ],
            "windows",
            "x86_64",
        )
        .unwrap();
        assert_eq!(update.version, "0.1.10");
        assert!(update.url.ends_with("Pochta_0.1.10_x64-setup.exe"));
    }

    #[test]
    fn matches_platform_and_architecture() {
        let universal = asset("v0.2.0", "macos", "aarch64");
        assert!(check("0.1.3", vec![universal.clone()], "macos", "aarch64").is_some());
        assert!(check("0.1.3", vec![universal], "macos", "x86_64").is_some());
        assert!(check(
            "0.1.3",
            vec![asset("v0.2.0", "windows", "x86_64")],
            "macos",
            "aarch64"
        )
        .is_none());
        assert!(check(
            "0.1.3",
            vec![asset("v0.2.0", "windows", "x86_64")],
            "windows",
            "aarch64"
        )
        .is_none());
    }

    #[test]
    fn skips_newer_incompatible_release_and_checks_older_releases() {
        let update = check(
            "0.1.3",
            vec![
                asset("v0.3.0", "windows", "x86_64"),
                asset("v0.2.0", "macos", "aarch64"),
            ],
            "macos",
            "aarch64",
        )
        .unwrap();
        assert_eq!(update.version, "0.2.0");
    }

    #[test]
    fn ignores_incomplete_invalid_and_untrusted_releases() {
        for (key, value) in [
            ("assets", json!([])),
            ("draft", json!(true)),
            ("prerelease", json!(true)),
            ("published_at", json!(null)),
            ("tag_name", json!("latest")),
            (
                "html_url",
                json!("https://github.com/another/project/releases/tag/v0.2.0"),
            ),
        ] {
            let mut payload = asset("v0.2.0", "windows", "x86_64");
            payload[key] = value;
            assert!(
                check("0.1.3", vec![payload], "windows", "x86_64").is_none(),
                "{key}"
            );
        }
        assert!(check(
            "0.1.3",
            vec![release("v0.2.0-rc.1", "Pochta_0.2.0-rc.1_x64-setup.exe")],
            "windows",
            "x86_64"
        )
        .is_none());
        assert!(check(
            "0.1.3",
            vec![json!({"message": "API rate limit exceeded"})],
            "windows",
            "x86_64"
        )
        .is_none());
    }

    #[test]
    fn ignores_request_errors() {
        let current = Version::new(0, 1, 3);
        assert!(tauri::async_runtime::block_on(fetch_update(
            &current,
            "http://127.0.0.1:0",
            "windows",
            "x86_64"
        ))
        .is_none());
    }

    #[test]
    fn only_a_manifest_uploaded_with_the_selected_release_is_eligible() {
        let mut payload = asset("v0.2.2", "windows", "x86_64");
        let manifest = format!("{DOWNLOAD}v0.2.2/latest.json");
        payload["assets"].as_array_mut().unwrap().push(json!({
            "name": "latest.json", "state": "uploaded", "size": 10, "browser_download_url": manifest,
        }));
        let candidate = check("0.2.1", vec![payload.clone()], "windows", "x86_64").unwrap();
        assert_eq!(candidate.manifest.as_deref(), Some(manifest.as_str()));
        assert!(!candidate.installable);
        payload["assets"][1]["browser_download_url"] = json!("https://example.test/latest.json");
        assert!(check("0.2.1", vec![payload], "windows", "x86_64")
            .unwrap()
            .manifest
            .is_none());
        assert!(!approved_package(
            "0.2.2-rc.1",
            "https://example.test/update.exe",
            false
        ));
    }
}
