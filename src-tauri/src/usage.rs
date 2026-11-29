//! Claude 구독 사용량. Claude Code가 로그인하며 받아 둔 토큰으로 Anthropic의 사용량 주소를 불러, 5시간 창과 주간 한도를 얼마나 썼는지 받아 온다.
//! 토큰은 읽어서 Anthropic에만 보내고 어디에도 적지 않는다. 문서에 없는 주소라 언제든 바뀔 수 있으니, 안 되면 조용히 빈 값을 낸다.
//! 설정에서 켠 사람에게만 돈다.
use crate::lang::say;
use std::{
    io::Write,
    path::PathBuf,
    process::{Command, Stdio},
};

use serde::Serialize;
use serde_json::Value;

/// 한도 하나: 이름("5시간", "주간", "주간 Fable"), 쓴 비율(%), 다시 차는 때(초, 모르면 0)
#[derive(Serialize)]
pub struct Limit {
    name: String,
    used: f64,
    resets: u64,
}

/// Claude Code의 로그인 토큰. macOS는 키체인에, 그 밖에는 ~/.claude/.credentials.json 에 있다
fn token() -> Option<String> {
    let text = Command::new("security")
        .args(["find-generic-password", "-s", "Claude Code-credentials", "-w"])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).into_owned())
        .or_else(|| std::fs::read_to_string(PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".claude/.credentials.json")).ok())?;
    let value: Value = serde_json::from_str(text.trim()).ok()?;
    value.get("claudeAiOauth")?.get("accessToken")?.as_str().map(str::to_owned)
}

/// Claude Code의 로그인으로 Anthropic의 주소 하나를 읽는다
fn get(url: &str) -> Result<Vec<u8>, String> {
    let token = token().ok_or_else(|| say("Claude Code의 로그인 정보를 읽지 못했다", "Could not read the Claude Code login"))?;
    // 토큰이 프로세스 목록에 보이지 않게 명령줄이 아니라 표준 입력으로 넘긴다
    let mut child = Command::new("curl")
        .args(["-s", "-m", "12", "-K", "-", url])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = write!(stdin, "header = \"Authorization: Bearer {token}\"\nheader = \"anthropic-beta: oauth-2025-04-20\"\nheader = \"anthropic-version: 2023-06-01\"\nheader = \"Accept: application/json\"\n");
    }
    Ok(child.wait_with_output().map_err(|e| e.to_string())?.stdout)
}

/// 이 로그인으로 쓸 수 있는 모델들: (id, 보이는 이름). 최근 것이 앞에 온다. 봇마다 모델을 고를 때 후보로 쓴다
#[tauri::command(async)]
pub fn claude_models() -> Result<Vec<(String, String)>, String> {
    let value: Value = serde_json::from_slice(&get("https://api.anthropic.com/v1/models?limit=100")?).map_err(|_| say("모델 목록을 읽지 못했다", "Could not read the model list"))?;
    Ok(value
        .get("data")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| Some((m.get("id")?.as_str()?.to_owned(), m.get("display_name").and_then(Value::as_str).unwrap_or("").to_owned())))
        .collect())
}

#[tauri::command(async)]
pub fn claude_usage() -> Result<Vec<Limit>, String> {
    let out = get("https://api.anthropic.com/api/oauth/usage")?;
    let value: Value = serde_json::from_slice(&out).map_err(|_| say("사용량 답을 읽지 못했다", "Could not read the usage response"))?;
    let Some(map) = value.as_object() else { return Err(say("사용량 답의 모양이 다르다", "The usage response has an unexpected shape")) };
    let mut limits = Vec::new();
    // 새 모양: limits 목록에 한도가 하나씩 들어 있다 (세션 창, 주간 전체, 모델별 주간)
    for item in map.get("limits").and_then(Value::as_array).into_iter().flatten() {
        let Some(used) = item.get("percent").and_then(Value::as_f64) else { continue };
        let scoped = item.get("scope").and_then(|s| s.get("model")).and_then(|m| m.get("display_name")).and_then(Value::as_str);
        let name = match (item.get("kind").and_then(Value::as_str).unwrap_or(""), scoped) {
            ("session", _) => say("5시간", "5h"),
            ("weekly_all", _) => say("주간", "Weekly"),
            (_, Some(model)) => say(&format!("주간 {model}"), &format!("Weekly {model}")),
            (kind, None) => kind.to_owned(),
        };
        let resets = item.get("resets_at").and_then(Value::as_str).and_then(crate::habits::seconds).unwrap_or(0);
        limits.push(Limit { name, used, resets });
    }
    if !limits.is_empty() {
        return Ok(limits);
    }
    // 옛 모양: five_hour, seven_day, seven_day_<모델> 순으로. 값이 없는 한도(null)는 건너뛴다
    let mut keys: Vec<&String> = map.keys().filter(|k| k.as_str() == "five_hour" || k.starts_with("seven_day")).collect();
    keys.sort_by_key(|k| (k.as_str() != "five_hour", k.len(), k.to_string()));
    for key in keys {
        let Some(used) = map[key].get("utilization").and_then(Value::as_f64) else { continue };
        let name = match key.as_str() {
            "five_hour" => say("5시간", "5h"),
            "seven_day" => say("주간", "Weekly"),
            other => {
                let model = other.trim_start_matches("seven_day_");
                let mut chars = model.chars();
                format!("주간 {}", chars.next().map_or(String::new(), |c| c.to_uppercase().collect::<String>() + chars.as_str()))
            }
        };
        let resets = map[key].get("resets_at").and_then(Value::as_str).and_then(crate::habits::seconds).unwrap_or(0);
        limits.push(Limit { name, used, resets });
    }
    if limits.is_empty() {
        return Err(value.get("error").map_or(say("사용량이 비어 있다", "The usage response is empty"), |e| e.to_string().chars().take(120).collect()));
    }
    Ok(limits)
}

/// Codex 구독 사용량. Codex CLI가 대화 기록(~/.codex/sessions/연/월/일/*.jsonl)에 적어 두는 마지막 한도를 읽는다.
/// 네트워크도 로그인도 안 쓴다. 대신 Codex를 마지막으로 쓴 때의 값이고, 다시 찰 때가 지났으면 0으로 본다
#[tauri::command(async)]
pub fn codex_usage() -> Vec<Limit> {
    let root = PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".codex/sessions");
    let sorted = |dir: &PathBuf| -> Vec<PathBuf> {
        let mut list: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).collect();
        list.sort();
        list.reverse();
        list
    };
    // 최근 날짜부터 파일 20개까지. 오늘 연 세션이 아직 한도를 안 적었을 수 있다
    let mut files = Vec::new();
    'all: for year in sorted(&root) {
        for month in sorted(&year) {
            for day in sorted(&month) {
                files.extend(sorted(&day).into_iter().filter(|p| p.extension().is_some_and(|x| x == "jsonl")));
                if files.len() >= 20 {
                    break 'all;
                }
            }
        }
    }
    files.sort_by_key(|p| std::cmp::Reverse(std::fs::metadata(p).and_then(|m| m.modified()).ok()));
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    for file in files {
        let Ok(text) = std::fs::read_to_string(&file) else { continue };
        let Some(limits) = text.lines().rev().filter(|l| l.contains("\"rate_limits\"")).find_map(|l| serde_json::from_str::<Value>(l).ok()?.get("payload")?.get("rate_limits").filter(|r| r.get("primary").is_some_and(|p| !p.is_null())).cloned()) else { continue };
        return ["primary", "secondary"]
            .iter()
            .filter_map(|key| {
                let window = limits.get(key)?;
                let resets = window.get("resets_at").and_then(Value::as_u64).unwrap_or(0);
                let used = if resets > 0 && resets <= now { 0.0 } else { window.get("used_percent")?.as_f64()? };
                let name = match window.get("window_minutes").and_then(Value::as_u64) {
                    Some(10080) => say("Codex 주간", "Codex weekly"),
                    Some(m) if m % 60 == 0 => format!("Codex {}h", m / 60),
                    _ => "Codex".to_owned(),
                };
                Some(Limit { name, used, resets })
            })
            .collect();
    }
    Vec::new()
}

/// 연동된 계정 하나: 이메일, 요금제, 조직(Claude, 개인 조직이면 비움). 모르면 빈 글
#[derive(Serialize, Default)]
pub struct Account {
    email: String,
    plan: String,
    more: String,
}

fn title(word: &str) -> String {
    let mut chars = word.chars();
    chars.next().map_or(String::new(), |c| c.to_uppercase().collect::<String>() + chars.as_str())
}

/// 어느 계정으로 로그인했는지. 둘 다 이 맥의 파일만 읽는다.
/// Claude는 ~/.claude.json 의 계정 정보, Codex는 ~/.codex/auth.json 의 신원 토큰(id_token) 안에 적힌 이메일과 요금제.
/// 로그인 토큰 자체는 읽지도 내보내지도 않는다
#[tauri::command(async)]
pub fn accounts() -> (Option<Account>, Option<Account>) {
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let read = |path: &str| std::fs::read_to_string(home.join(path)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap_or("").to_owned();
    let claude = read(".claude.json").and_then(|v| v.get("oauthAccount").cloned()).map(|a| {
        // "claude_max" + "default_claude_max_5x" → "Max 5x"
        let kind = text(&a, "organizationType");
        let tier = text(&a, "organizationRateLimitTier");
        let times = tier.rsplit('_').next().filter(|t| t.ends_with('x') && t[..t.len() - 1].parse::<u32>().is_ok()).unwrap_or("");
        let plan = [title(kind.trim_start_matches("claude_")), times.to_owned()].iter().filter(|s| !s.is_empty()).cloned().collect::<Vec<_>>().join(" ");
        Account { email: text(&a, "emailAddress"), plan, more: Some(text(&a, "organizationName")).filter(|o| !o.ends_with("'s Organization")).unwrap_or_default() }
    });
    let codex = read(".codex/auth.json").map(|a| {
        let Some(token) = a.get("tokens").and_then(|t| t.get("id_token")).and_then(Value::as_str) else {
            return Account { plan: say("API 키", "API key"), ..Default::default() };
        };
        use base64::Engine;
        let claims = token.split('.').nth(1).and_then(|p| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(p.trim_end_matches('=')).ok()).and_then(|b| serde_json::from_slice::<Value>(&b).ok()).unwrap_or_default();
        let auth = claims.get("https://api.openai.com/auth").cloned().unwrap_or_default();
        // 구독 끝나는 날도 적혀 있지만 토큰을 받은 때의 값이라 지난 날짜가 남아 있곤 해서 쓰지 않는다
        Account { email: text(&claims, "email"), plan: title(&text(&auth, "chatgpt_plan_type")), more: String::new() }
    });
    (claude, codex)
}
