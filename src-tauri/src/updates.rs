use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;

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
            Some((version, asset.browser_download_url.clone()))
        })
        .max_by(|(left, _), (right, _)| left.cmp_precedence(right))
        .map(|(version, url)| Update {
            version: version.to_string(),
            url,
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
    fetch_update(
        &app.package_info().version,
        API,
        std::env::consts::OS,
        std::env::consts::ARCH,
    )
    .await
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
}
