//! Datadog: 울리는 모니터를 읽기만 한다. 고치거나 끄지 않는다.
//! API 키와 Application 키는 macOS 키체인에만 둔다. 키체인에는 `security -i`의 표준 입력으로,
//! HTTP에는 curl 설정을 표준 입력으로 넘겨 프로세스 목록에 키가 보이지 않게 한다. 화면에는 키를 돌려주지 않는다.

use crate::lang::say;
use serde::Serialize;
use serde_json::Value;
use std::{
    io::Write,
    process::{Command, Stdio},
};

const SERVICE: &str = "julgi-datadog";
/// 고를 수 있는 사이트. 사이트마다 API 주소와 화면 주소가 다르다
const SITES: [&str; 6] = ["datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com", "ddog-gov.com"];

fn check_site(site: &str) -> Result<(), String> {
    if SITES.contains(&site) { Ok(()) } else { Err(say("Datadog 사이트가 이상하다", "Unknown Datadog site")) }
}

fn api_base(site: &str) -> String {
    format!("https://api.{site}")
}

/// 사람이 보는 화면의 주소: US1·EU는 app. 이 붙고 나머지는 사이트 그대로
pub fn app_base(site: &str) -> String {
    if site == "datadoghq.com" || site == "datadoghq.eu" { format!("https://app.{site}") } else { format!("https://{site}") }
}

fn key(site: &str, which: &str) -> Option<String> {
    let out = Command::new("security").args(["find-generic-password", "-s", SERVICE, "-a", &format!("{site}:{which}"), "-w"]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned()).filter(|t| !t.is_empty())
}

fn save_key(site: &str, which: &str, value: &str) -> Result<(), String> {
    if value.is_empty() || !value.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(say("키에 쓸 수 없는 글자가 있다", "The key contains a character that is not allowed"));
    }
    let mut child = Command::new("security").arg("-i").stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        writeln!(stdin, "add-generic-password -U -s {SERVICE} -a \"{site}:{which}\" -w \"{value}\"").map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() { Ok(()) } else { Err(say("키체인에 넣지 못했다", "Could not save to the keychain")) }
}

/// GET 한 번. 키는 curl 설정으로 표준 입력에 싣는다
fn get(site: &str, api: &str, app: &str, path: &str) -> Result<Value, String> {
    check_site(site)?;
    let mut child = Command::new("curl")
        .args(["-sS", "-m", "20", "-K", "-", "-w", "\n%{http_code}"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        let cfg = format!("url = \"{}{path}\"\nheader = \"DD-API-KEY: {api}\"\nheader = \"DD-APPLICATION-KEY: {app}\"\nheader = \"Accept: application/json\"\n", api_base(site));
        stdin.write_all(cfg.as_bytes()).map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout);
    let (body, code) = text.rsplit_once('\n').unwrap_or(("", &text));
    let code: u16 = code.trim().parse().unwrap_or(0);
    match code {
        0 => Err(say("Datadog에 닿지 못했다", "Could not reach Datadog")),
        401 | 403 => Err(say(&format!("Datadog 키가 맞지 않거나 권한이 없다 ({code})"), &format!("The Datadog keys are wrong or lack permission ({code})"))),
        c if c >= 400 => Err(say(&format!("Datadog 오류 {c}"), &format!("Datadog error {c}"))),
        _ => serde_json::from_str(body).map_err(|e| e.to_string()),
    }
}

fn get_saved(site: &str, path: &str) -> Result<Value, String> {
    let (api, app) = key(site, "api").zip(key(site, "app")).ok_or_else(|| say("Datadog에 연결돼 있지 않다", "Datadog is not connected"))?;
    get(site, &api, &app, path)
}

/// 연결: 두 키로 모니터 목록을 읽어 보고 되면 키체인에 넣는다
#[tauri::command(async)]
pub fn dd_connect(site: String, api_key: String, app_key: String) -> Result<(), String> {
    let (api, app) = (api_key.trim(), app_key.trim());
    get(&site, api, app, "/api/v1/monitor/search?per_page=1")?;
    save_key(&site, "api", api)?;
    save_key(&site, "app", app)
}

#[tauri::command(async)]
pub fn dd_disconnect(site: String) {
    for which in ["api", "app"] {
        let _ = Command::new("security").args(["delete-generic-password", "-s", SERVICE, "-a", &format!("{site}:{which}")]).output();
    }
}

#[derive(Serialize)]
pub struct Alert {
    id: u64,
    name: String,
    /// Alert, Warn, No Data
    status: String,
    tags: Vec<String>,
    /// 마지막으로 울린 때(유닉스 초). 모르면 0
    since: u64,
    url: String,
}

/// 지금 울리는 모니터들(Alert, Warn)
#[tauri::command(async)]
pub fn dd_alerts(site: String) -> Result<Vec<Alert>, String> {
    let mut list = Vec::new();
    for status in ["alert", "warn"] {
        let v = get_saved(&site, &format!("/api/v1/monitor/search?query=status:{status}&per_page=50"))?;
        for m in v["monitors"].as_array().into_iter().flatten() {
            let Some(id) = m["id"].as_u64() else { continue };
            list.push(Alert {
                id,
                name: m["name"].as_str().unwrap_or("").to_owned(),
                status: m["status"].as_str().unwrap_or(status).to_owned(),
                tags: m["tags"].as_array().into_iter().flatten().filter_map(|t| t.as_str().map(str::to_owned)).collect(),
                since: m["last_triggered_ts"].as_u64().unwrap_or(0),
                url: format!("{}/monitors/{id}", app_base(&site)),
            });
        }
    }
    Ok(list)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sites_map_to_api_and_app_hosts() {
        assert_eq!(api_base("us5.datadoghq.com"), "https://api.us5.datadoghq.com");
        assert_eq!(app_base("datadoghq.com"), "https://app.datadoghq.com");
        assert_eq!(app_base("us5.datadoghq.com"), "https://us5.datadoghq.com");
        assert!(check_site("evil.example.com").is_err());
    }
}
