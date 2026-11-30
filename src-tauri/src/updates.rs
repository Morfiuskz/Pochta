use semver::Version;
use serde::{Deserialize, Serialize};
use std::time::Duration;

const API: &str = "https://api.github.com/repos/Morfiuskz/Pochta/releases/latest";
const REPO: &str = "https://github.com/Morfiuskz/Pochta";
const RELEASE: &str = "https://github.com/Morfiuskz/Pochta/releases/tag/";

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

fn available(current: &Version, release: Release) -> Option<Update> {
    let version = stable_version(&release.tag_name)?;
    chrono::DateTime::parse_from_rfc3339(release.published_at.as_deref()?).ok()?;
    let installer = format!("Pochta_{version}_x64-setup.exe");
    let download = format!("{REPO}/releases/download/{}/{installer}", release.tag_name);
    if release.draft
        || release.prerelease
        || !version.cmp_precedence(current).is_gt()
        || release.html_url != format!("{RELEASE}{}", release.tag_name)
        || !release.assets.iter().any(|asset| {
            asset.name == installer
                && asset.state == "uploaded"
                && asset.size > 0
                && asset.browser_download_url == download
        })
    {
        return None;
    }
    Some(Update {
        version: version.to_string(),
        url: release.html_url,
    })
}

async fn fetch_update(current: &Version, endpoint: &str) -> Option<Update> {
    let release = reqwest::Client::builder()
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
    available(current, release)
}

#[tauri::command]
pub(crate) async fn check_update(app: tauri::AppHandle) -> Option<Update> {
    fetch_update(&app.package_info().version, API).await
}

#[tauri::command]
pub(crate) fn open_update_release(url: &str) -> crate::model::Result<()> {
    if url.strip_prefix(RELEASE).and_then(stable_version).is_none() {
        return Err("Некорректная ссылка на обновление".into());
    }
    webbrowser::open(url).map_err(|_| "Не удалось открыть страницу релиза".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn release(tag: &str) -> serde_json::Value {
        let version = tag.trim_start_matches('v');
        let name = format!("Pochta_{version}_x64-setup.exe");
        json!({
            "tag_name": tag,
            "html_url": format!("{RELEASE}{tag}"),
            "draft": false, "prerelease": false, "published_at": "2026-12-01T00:00:00Z",
            "assets": [{
                "name": name, "state": "uploaded", "size": 1,
                "browser_download_url": format!("{REPO}/releases/download/{tag}/{name}")
            }]
        })
    }

    fn check(current: &str, payload: serde_json::Value) -> Option<Update> {
        available(
            &Version::parse(current).unwrap(),
            serde_json::from_value(payload).ok()?,
        )
    }

    #[test]
    fn checks_semver_precedence() {
        assert!(check("0.1.2", release("v0.1.2")).is_none());
        assert!(check("0.1.2", release("v0.1.2+build.1")).is_none());
        assert!(check("0.1.2", release("v0.1.1")).is_none());
        assert_eq!(
            check("0.1.9", release("v0.1.10")).unwrap().version,
            "0.1.10"
        );
        assert_eq!(
            check("0.1.1", release("v0.1.2")).unwrap().url,
            format!("{RELEASE}v0.1.2")
        );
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
                json!("https://github.com/another/project/releases/tag/v0.1.2"),
            ),
        ] {
            let mut payload = release("v0.1.2");
            payload[key] = value;
            assert!(check("0.1.1", payload).is_none(), "{key}");
        }
        assert!(check("0.1.1", release("v0.1.2-rc.1")).is_none());
        assert!(check("0.1.1", json!({"message": "API rate limit exceeded"})).is_none());
    }

    #[test]
    fn ignores_request_errors() {
        let current = Version::new(0, 1, 2);
        assert!(
            tauri::async_runtime::block_on(fetch_update(&current, "http://127.0.0.1:0")).is_none()
        );
    }
}
