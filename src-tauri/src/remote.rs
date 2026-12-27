//! 폰에서 보기. Julgi가 작은 웹 화면을 띄워, 밖에서도 내 차례인 세션에 답하고 새 일을 던질 수 있게 한다.
//! 폰에서 하는 일은 넷이다: 무엇이 도는지 보기, 묻는 말에 답하기, 새 일 던지기, 세션의 터미널을 실시간으로 보고 키 누르기.
//! 받는 곳은 Tailscale 망(100.64.0.0/10)과 이 맥 자신뿐이고, 그 안에서도 주소에 든 토큰이 맞아야 한다.
//! 화면에 보일 상태는 앱이 주기적으로 넘겨 주고(remote_publish), 폰이 시킨 일은 세션들이 쓰는 것과 같은 inbox에 적어 앱이 처리한다.
use crate::lang::say;
use tauri::Emitter;

use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    net::IpAddr,
    path::PathBuf,
    process::Command,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{sync_channel, RecvTimeoutError, SyncSender},
        LazyLock, Mutex, OnceLock,
    },
    time::Duration,
};

use tiny_http::{Header, Method, Response, Server};

static STATE: Mutex<String> = Mutex::new(String::new());
static ON: AtomicBool = AtomicBool::new(false);
static STARTED: OnceLock<u16> = OnceLock::new();

/// 터미널 하나를 폰으로 흘려보내는 자리: 지금 보고 있는 폰들
#[derive(Default)]
struct Tap {
    viewers: Vec<(u64, SyncSender<Vec<u8>>)>,
}

static TAPS: LazyLock<Mutex<HashMap<u32, Tap>>> = LazyLock::new(Default::default);
static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
static NEXT: AtomicU64 = AtomicU64::new(1);

pub fn attach(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

/// 터미널이 찍은 글자를 보고 있는 폰들에 넘긴다. 받는 쪽이 밀리면(느린 망) 그 폰은 끊고, 폰이 다시 붙어 새로 그린다
pub fn feed(id: u32, bytes: &[u8]) {
    if let Ok(mut taps) = TAPS.lock() {
        if let Some(tap) = taps.get_mut(&id).filter(|tap| !tap.viewers.is_empty()) {
            tap.viewers.retain(|(_, to)| to.try_send(bytes.to_vec()).is_ok());
        }
    }
}

/// 터미널이 떴거나 맥에서 크기를 바꾸려 한다. 돌려주는 값: 그 크기를 적용해도 되는가 (폰이 보는 중이면 아니다)
pub fn sized(id: u32) -> bool {
    TAPS.lock().map_or(true, |mut taps| taps.entry(id).or_default().viewers.is_empty())
}

/// 터미널이 끝났다. 보던 폰에 알리고 끊는다
pub fn gone(id: u32) {
    if let Some(tap) = TAPS.lock().ok().and_then(|mut taps| taps.remove(&id)) {
        for (_, to) in tap.viewers {
            let _ = to.try_send(b"\x1b]7777;gone\x07".to_vec());
        }
    }
}

/// 맥에서 Julgi를 다시 쓰기 시작했다. 보던 폰을 모두 끊어 터미널 크기를 맥에 돌려준다
#[tauri::command]
pub fn remote_reclaim() {
    if let Ok(mut taps) = TAPS.lock() {
        for tap in taps.values_mut() {
            for (_, to) in tap.viewers.drain(..) {
                let _ = to.try_send(b"\x1b]7777;mac\x07".to_vec());
            }
        }
    }
}

/// 폰 하나에 터미널을 흘려보낸다. 터미널 크기를 폰에 맞추면 Claude Code가 그 폭으로 화면을 새로 그리고, 그것이 폰의 첫 화면이 된다.
/// 폰이 나가면(끊김, 맥이 되찾음, 터미널 끝) 마지막 폰일 때 맥 크기로 되돌린다
fn stream(request: tiny_http::Request, id: u32, cols: u16, rows: u16) {
    let (to, from) = sync_channel::<Vec<u8>>(512);
    let me = NEXT.fetch_add(1, Ordering::Relaxed);
    let known = TAPS.lock().ok().is_some_and(|mut taps| taps.get_mut(&id).map(|tap| tap.viewers.push((me, to))).is_some());
    if !known {
        let _ = request.respond(json("{\"error\":\"no terminal\"}".into(), 404));
        return;
    }
    let mut out = request.into_writer();
    let mut alive = out.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nX-Accel-Buffering: no\r\nConnection: close\r\n\r\n").and_then(|_| out.flush()).is_ok();
    if let Some(app) = APP.get() {
        // 맥의 터미널이 먼저 같은 폭이 되어야 한다. 폭이 다른 채로 프로그램이 다시 그리면 맥 화면의 글자가 겹친다
        let _ = app.emit("pty-held", (id, cols, rows));
        std::thread::sleep(Duration::from_millis(250));
        // 크기가 같으면 새로 그리지 않으니 한 줄 줄였다 맞춘다
        crate::pty_size(app, id, cols, rows.saturating_sub(1).max(2));
        crate::pty_size(app, id, cols, rows);
    }
    while alive {
        alive = match from.recv_timeout(Duration::from_secs(5)) {
            Ok(mut bytes) => {
                while let Ok(more) = from.try_recv() {
                    bytes.extend(more);
                }
                out.write_all(&bytes).and_then(|_| out.flush()).is_ok()
            }
            // 조용할 때도 폰이 살아 있는지 알아야 크기를 되돌릴 수 있다
            Err(RecvTimeoutError::Timeout) => out.write_all(b"\x1b]7777;ok\x07").and_then(|_| out.flush()).is_ok(),
            Err(RecvTimeoutError::Disconnected) => false,
        };
    }
    let last = TAPS.lock().ok().is_some_and(|mut taps| {
        taps.get_mut(&id).is_some_and(|tap| {
            tap.viewers.retain(|(who, _)| *who != me);
            tap.viewers.is_empty()
        })
    });
    // 마지막 폰이 나갔다. 맥의 터미널이 제 크기로 돌아가며 프로그램의 크기도 되돌린다 (terms.free)
    if let (true, Some(app)) = (last, APP.get()) {
        let _ = app.emit("pty-freed", id);
    }
}

fn root() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".julgi")
}

/// 주소에 넣는 토큰. 처음 켤 때 한 번 만들어 ~/.julgi/remote-token 에 둔다. 지우면 새로 만든다
fn token() -> String {
    let path = root().join("remote-token");
    if let Ok(text) = fs::read_to_string(&path) {
        if text.trim().len() >= 24 {
            return text.trim().to_owned();
        }
    }
    let mut bytes = [0u8; 16];
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        let _ = file.read_exact(&mut bytes);
    }
    let made: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let _ = fs::write(&path, &made);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    made
}

/// tailscale 명령을 돌려 표준 출력을 준다. 깔려 있지 않거나 실패하면 None.
/// 앱에서 띄운 Tailscale.app 실행 파일은 TERM이 없으면 CLI가 아니라 앱으로 뜨려다 "이미 떠 있다"며 끝난다. TAILSCALE_BE_CLI로 CLI로 돌린다
fn tailscale(args: &[&str]) -> Option<Vec<u8>> {
    ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"]
        .iter()
        .find_map(|bin| Command::new(bin).args(args).env("TAILSCALE_BE_CLI", "1").output().ok().filter(|out| out.status.success()).map(|out| out.stdout))
}

fn tailnet_status() -> Option<serde_json::Value> {
    serde_json::from_slice(&tailscale(&["status", "--json"])?).ok()
}

/// 이 맥의 Tailscale 주소. Tailscale이 꺼져 있거나 없으면 None
fn tailnet_ip() -> Option<String> {
    let text = String::from_utf8(tailscale(&["ip", "-4"])?).ok()?;
    text.lines().map(str::trim).find(|l| l.starts_with("100.") && l.parse::<IpAddr>().is_ok()).map(str::to_owned)
}

/// 요청한 기기가 이 맥과 같은 Tailscale 계정의 기기인가. 그런 기기는 토큰 없이 들인다 (내 폰, 내 다른 맥).
/// 태그를 단 기기(서버 등)는 사람 계정이 아니라서 들이지 않는다. 10분 동안 기억한다
fn same_owner(peer: Option<IpAddr>) -> bool {
    static SEEN: LazyLock<Mutex<HashMap<IpAddr, (bool, std::time::Instant)>>> = LazyLock::new(Default::default);
    let Some(ip) = peer.filter(|ip| !ip.is_loopback()) else { return false };
    if let Some((ok, at)) = SEEN.lock().ok().and_then(|seen| seen.get(&ip).copied()) {
        if at.elapsed() < Duration::from_secs(600) {
            return ok;
        }
    }
    let me = tailnet_status().and_then(|s| s["Self"]["UserID"].as_u64());
    let who: Option<serde_json::Value> = tailscale(&["whois", "--json", &ip.to_string()]).and_then(|out| serde_json::from_slice(&out).ok());
    let ok = match (me, who) {
        (Some(me), Some(who)) => who["UserProfile"]["ID"].as_u64() == Some(me) && who["Node"]["Tags"].as_array().is_none_or(|tags| tags.is_empty()),
        _ => false,
    };
    if let Ok(mut seen) = SEEN.lock() {
        seen.insert(ip, (ok, std::time::Instant::now()));
    }
    ok
}

/// 이 맥의 Tailscale 이름(예: macbook.tail1234.ts.net). 이름으로 찾기(MagicDNS)가 켜져 있을 때만 준다.
/// 숫자 주소보다 알아보기 쉽고, 주소가 바뀌어도 그대로다
fn tailnet_name() -> Option<String> {
    let value = tailnet_status()?;
    if value["CurrentTailnet"]["MagicDNSEnabled"].as_bool() != Some(true) {
        return None;
    }
    let name = value["Self"]["DNSName"].as_str()?.trim_end_matches('.').to_owned();
    (!name.is_empty()).then_some(name)
}

/// 이 맥의 이름(시스템 설정 → 일반 → 정보의 이름). 못 읽으면 빈 값
fn mac_name() -> String {
    static NAME: OnceLock<String> = OnceLock::new();
    NAME.get_or_init(|| Command::new("scutil").args(["--get", "ComputerName"]).output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_owned()).unwrap_or_default()).clone()
}

/// Tailscale 망(100.64.0.0/10)이나 이 맥 자신에게서 온 것인가
fn trusted(peer: Option<IpAddr>) -> bool {
    match peer {
        Some(IpAddr::V4(ip)) => ip.is_loopback() || (ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1])),
        Some(IpAddr::V6(ip)) => ip.is_loopback() || ip.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback() || (v4.octets()[0] == 100 && (64..128).contains(&v4.octets()[1]))),
        None => false,
    }
}

fn param<'a>(url: &'a str, key: &str) -> Option<&'a str> {
    url.split_once('?')?.1.split('&').find_map(|pair| pair.strip_prefix(key)?.strip_prefix('='))
}

fn json(body: String, code: u16) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(body).with_status_code(code).with_header(Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap()).with_header(Header::from_bytes("Cache-Control", "no-store").unwrap())
}

/// 폰이 시킨 일을 inbox에 적는다. 앱이 세션들의 요청과 같은 길로 처리한다
fn ask(cmd: &str, target: &str, body: &str) -> bool {
    let dir = root().join("inbox");
    let _ = fs::create_dir_all(&dir);
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let file = dir.join(format!("{stamp}-phone"));
    let text = format!("{cmd}\nphone\n{}\n{body}\n", target.replace('\n', " "));
    fs::write(file.with_extension("tmp"), text).and_then(|_| fs::rename(file.with_extension("tmp"), file.with_extension("req"))).is_ok()
}

/// 맥이 폰에 보여 준 세션 하나(STATE에 적힌 것). 폰이 보낸 값은 여기 있는 것만 믿는다
fn shown_session(field: &str, value: &serde_json::Value) -> Option<serde_json::Value> {
    let state: serde_json::Value = serde_json::from_str(&STATE.lock().ok()?.clone()).ok()?;
    state["sessions"].as_array()?.iter().find(|s| &s[field] == value).cloned()
}

/// 폰이 gzip을 받으면 압축해서 준다. 화면 파일은 3분의 1로 준다. 같은 글은 한 번만 압축해 둔다
fn packed(request: &tiny_http::Request, body: &'static str, kind: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    use std::io::Write;
    static DONE: Mutex<Vec<(usize, Vec<u8>)>> = Mutex::new(Vec::new());
    let gzip = request.headers().iter().any(|h| h.field.equiv("Accept-Encoding") && h.value.as_str().contains("gzip"));
    let typed = |r: Response<std::io::Cursor<Vec<u8>>>| r.with_header(Header::from_bytes("Content-Type", kind).unwrap());
    if !gzip {
        return typed(Response::from_data(body.as_bytes().to_vec()));
    }
    let id = body.as_ptr() as usize;
    let mut done = DONE.lock().unwrap_or_else(|e| e.into_inner());
    if !done.iter().any(|(k, _)| *k == id) {
        let mut z = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        let _ = z.write_all(body.as_bytes());
        done.push((id, z.finish().unwrap_or_default()));
    }
    let bytes = done.iter().find(|(k, _)| *k == id).map(|(_, b)| b.clone()).unwrap_or_default();
    typed(Response::from_data(bytes)).with_header(Header::from_bytes("Content-Encoding", "gzip").unwrap())
}

/// 큰 JSON 답은 폰이 받을 수 있으면 압축해서 보낸다. 상태는 1초마다 가는 것이라 그대로 보내면 폰의 데이터를 시간당 백 메가 넘게 쓴다
fn zipped(request: &tiny_http::Request, body: String, code: u16) -> Response<std::io::Cursor<Vec<u8>>> {
    use std::io::Write;
    let gzip = body.len() > 1024 && request.headers().iter().any(|h| h.field.equiv("Accept-Encoding") && h.value.as_str().contains("gzip"));
    if !gzip {
        return json(body, code);
    }
    let mut z = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    let _ = z.write_all(body.as_bytes());
    let Ok(bytes) = z.finish() else { return json(body, code) };
    Response::from_data(bytes)
        .with_status_code(code)
        .with_header(Header::from_bytes("Content-Type", "application/json; charset=utf-8").unwrap())
        .with_header(Header::from_bytes("Cache-Control", "no-store").unwrap())
        .with_header(Header::from_bytes("Content-Encoding", "gzip").unwrap())
}

/// 압축에 더해, 폰이 가진 답과 같으면 본문 없이 "그대로"(304)라고만 한다. 폰이 표를 보낼 때만이다 (진행 과정처럼 1초마다 묻는 것에 쓴다)
fn zjson(request: &tiny_http::Request, body: String, code: u16) -> Response<std::io::Cursor<Vec<u8>>> {
    let tag = same_tag(&body);
    let same = code == 200 && request.headers().iter().any(|h| h.field.equiv("If-None-Match") && h.value.as_str() == tag);
    let reply = if same { Response::from_data(Vec::new()).with_status_code(304) } else { zipped(request, body, code) };
    reply.with_header(Header::from_bytes("ETag", tag.as_str()).unwrap())
}

/// 이번에 켜진 Julgi를 가리키는 값
fn boot() -> String {
    static BOOT: LazyLock<String> = LazyLock::new(|| format!("{}-{:?}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis()));
    BOOT.clone()
}

/// 터미널 번호로 찾은 세션이 폰이 말한 그 세션인가. 맥을 다시 켜면 번호를 처음부터 다시 매긴다.
/// 폰이 그 전의 화면을 들고 있다가 누르면 번호는 이미 다른 세션의 것일 수 있다. 이름을 안 보내는 옛 화면은 그대로 받는다
fn same_session(found: &serde_json::Value, of: Option<&str>) -> bool {
    of.is_none_or(|key| found["key"].as_str() == Some(key))
}

#[cfg(test)]
mod same_session_tests {
    #[test]
    fn a_reused_terminal_number_does_not_reach_another_session() {
        let found = serde_json::json!({ "key": "c:b", "pty": 3 });
        assert!(super::same_session(&found, Some("c:b")));
        assert!(!super::same_session(&found, Some("c:a")));
        assert!(super::same_session(&found, None));
    }
}

/// 글이 같으면 같은 표. 폰이 가진 상태와 지금 상태가 같은지 가리는 데 쓴다
fn same_tag(text: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    format!("\"{:x}\"", h.finish())
}

/// 화면 파일이 바뀌었는지 가리는 표. 빌드마다 화면이 같으면 같다
fn page_tag() -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    include_str!("../assets/remote.html").hash(&mut h);
    format!("\"{:x}\"", h.finish())
}

/// 세션 하나의 지난 차례들, 오래된 것이 앞. 갈아탄 줄기면 앞 세션의 것으로 채운다. 맨 뒤는 지금 차례다
fn turns_of_one(state: &serde_json::Value, key: &serde_json::Value) -> Vec<crate::ledger::Exchange> {
    const WANT: usize = 21;
    let Some(s) = state["sessions"].as_array().into_iter().flatten().find(|s| &s["key"] == key) else { return Vec::new() };
    let mut list = crate::ledger::exchanges(s["id"].as_str().unwrap_or(""), WANT, 40_000_000);
    for id in s["chain"].as_array().into_iter().flatten().rev().filter_map(|id| id.as_str()) {
        if list.len() >= WANT {
            break;
        }
        let mut before = crate::ledger::exchanges(id, WANT - list.len(), 8_000_000);
        before.append(&mut list);
        list = before;
    }
    list
}

/// 여러 세션의 답을 시간순으로(최근 것이 앞) 모은다. repo가 비었으면 모든 프로젝트. 일하는 중인 세션의 마지막 차례는 아직 답이 아니라 뺀다
fn digest(state: &serde_json::Value, repo: &str) -> Vec<serde_json::Value> {
    let picked: Vec<&serde_json::Value> = ["sessions", "sleeping"].iter().flat_map(|list| state[*list].as_array().into_iter().flatten()).filter(|s| repo.is_empty() || s["repo"] == repo).collect();
    // 세션마다 기록 파일 하나라 나눠서 같이 읽는다
    let mut all: Vec<(u64, serde_json::Value)> = std::thread::scope(|scope| {
        let jobs: Vec<_> = picked
            .chunks(picked.len().div_ceil(8).max(1))
            .map(|part| {
                scope.spawn(move || {
                    let mut out = Vec::new();
                    for s in part {
                        let mut turns = crate::ledger::exchanges(s["id"].as_str().unwrap_or(""), 8, 8_000_000);
                        if s["state"] == "run" || s["state"] == "hold" {
                            turns.pop();
                        }
                        out.extend(turns.into_iter().filter(|t| !t.text.is_empty()).map(|t| (t.at, serde_json::json!({ "id": s["id"], "key": s["key"], "name": s["name"], "repo": s["repo"], "said": t.said, "text": t.text, "at": t.at }))));
                    }
                    out
                })
            })
            .collect();
        jobs.into_iter().flat_map(|j| j.join().unwrap_or_default()).collect()
    });
    all.sort_by(|a, b| b.0.cmp(&a.0));
    all.truncate(60);
    all.into_iter().map(|(_, t)| t).collect()
}

fn body_json(request: &mut tiny_http::Request) -> serde_json::Value {
    let mut body = String::new();
    let _ = request.as_reader().take(40_000).read_to_string(&mut body);
    serde_json::from_str(&body).unwrap_or_default()
}

/// 폰에서 고른 그림. ~/.julgi/uploads 에 두고 그 경로를 돌려준다. 답에 경로를 붙이면 Claude Code가 그림을 읽는다
fn upload(request: &mut tiny_http::Request, url: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let ext = match param(url, "ext").unwrap_or("") {
        e @ ("png" | "jpg" | "gif" | "webp") => e,
        _ => "",
    };
    let mut bytes = Vec::new();
    let _ = request.as_reader().take(15_000_001).read_to_end(&mut bytes);
    let dir = root().join("uploads");
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    // 같은 밀리초에 올라온 그림이 서로 덮지 않게 차례 번호를 붙인다
    static NTH: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let path = dir.join(format!("phone-{stamp}-{}.{ext}", NTH.fetch_add(1, Ordering::Relaxed)));
    if ext.is_empty() || bytes.is_empty() || bytes.len() > 15_000_000 || fs::create_dir_all(&dir).and_then(|_| fs::write(&path, &bytes)).is_err() {
        json("{\"error\":\"upload\"}".into(), 400)
    } else {
        json(serde_json::json!({ "path": path.to_string_lossy() }).to_string(), 200)
    }
}

/// 폰이 답을 못 받아 같은 말을 다시 보냈는지 가린다. 처음 보는 번호면 true. 번호가 없으면 늘 처음으로 친다. 최근 32개만 기억한다
/// done이 false면 그 번호를 잊는다(맥에 넘기지 못했으니 다시 보내면 받아야 한다)
fn first_time(id: &str, done: bool) -> bool {
    static SEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let Ok(mut seen) = SEEN.lock() else { return true };
    if id.is_empty() {
        return true;
    }
    if !done {
        seen.retain(|s| s != id);
        return true;
    }
    if seen.iter().any(|s| s == id) {
        return false;
    }
    if seen.len() >= 32 {
        seen.remove(0);
    }
    seen.push(id.to_owned());
    true
}

#[cfg(test)]
mod once_tests {
    #[test]
    fn a_resent_message_is_taken_once_unless_it_failed() {
        assert!(super::first_time("t-a", true));
        assert!(!super::first_time("t-a", true));
        // 넘기지 못한 것은 잊어서 다시 받는다
        super::first_time("t-a", false);
        assert!(super::first_time("t-a", true));
        // 번호가 없는 옛 화면의 말은 늘 받는다
        assert!(super::first_time("", true) && super::first_time("", true));
    }
}

/// 폰에는 변경의 앞 12만 자만 보낸다. 잘려 나간 파일은 이름과 줄 수만 남긴다: "더한 줄\t뺀 줄\t경로" (작업 폴더의 변경과 같은 꼴)
fn trimmed(full: &str) -> (&str, Vec<String>) {
    const MAX: usize = 120_000;
    if full.len() <= MAX {
        return (full, Vec::new());
    }
    let at = (0..=MAX).rev().find(|&i| full.is_char_boundary(i)).unwrap_or(0);
    // (더한 줄, 뺀 줄, 줄 단위 변경이 있었나, 경로)
    let mut rest: Vec<(u32, u32, bool, &str)> = Vec::new();
    // 잘린 곳이 줄 가운데면 그 줄의 나머지는 버린다. 첫 파일 머리가 나오기 전의 줄은 반쯤 보낸 파일의 것이다
    let whole = at == 0 || full.as_bytes()[at - 1] == b'\n';
    for line in full[at..].lines().skip(if whole { 0 } else { 1 }) {
        if let Some(names) = line.strip_prefix("diff --git ") {
            rest.push((0, 0, false, names.rsplit_once(" b/").map_or(names, |(_, name)| name)));
        } else if let Some(last) = rest.last_mut() {
            // 머리의 "---", "+++" 줄은 @@ 앞에만 있다. @@ 뒤에서는 "--"로 시작하는 내용 줄도 뺀 줄이다
            if line.starts_with("@@") {
                last.2 = true;
            } else if last.2 && line.starts_with('+') {
                last.0 += 1;
            } else if last.2 && line.starts_with('-') {
                last.1 += 1;
            }
        }
    }
    (&full[..at], rest.into_iter().map(|(a, d, lines, name)| if lines { format!("{a}\t{d}\t{name}") } else { format!("-\t-\t{name}") }).collect())
}

#[cfg(test)]
mod trim_tests {
    #[test]
    fn a_long_diff_keeps_the_names_of_what_it_drops() {
        let short = "diff --git a/x b/x\n+1\n";
        assert_eq!(super::trimmed(short), (short, vec![]));
        let long = format!("diff --git a/big b/big\n{}diff --git a/한 글 b/한 글\n--- a/한 글\n+++ b/한 글\n@@ -1 +1,2 @@\n+a\n+b\n--- sql 주석\ndiff --git a/z.png b/z.png\nBinary files differ\n", "+가나다\n".repeat(20_000));
        let (head, rest) = super::trimmed(&long);
        assert!(head.len() <= 120_000 && long.starts_with(head));
        assert_eq!(rest, ["2\t1\t한 글", "-\t-\tz.png"]);
        // 자른 곳이 바로 파일 머리여도 그 파일을 빠뜨리지 않는다
        let edge = format!("{}diff --git a/y b/y\n@@ -0,0 +1 @@\n+1\n", "x".repeat(119_999) + "\n");
        assert_eq!(super::trimmed(&edge).1, ["1\t0\ty"]);
    }
}

fn serve(server: &Server, token: &str) {
    let (posts, line) = std::sync::mpsc::channel::<Box<dyn FnOnce() + Send>>();
    // 명령 하나가 죽어도 일꾼은 남는다. 일꾼이 사라지면 그 뒤의 답·키 입력이 전부 버려진다
    std::thread::spawn(move || {
        line.into_iter().for_each(|job| {
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job));
        })
    });
    for mut request in server.incoming_requests() {
        let url = request.url().to_owned();
        let path = url.split('?').next().unwrap_or("");
        if !ON.load(Ordering::Relaxed) || !trusted(request.remote_addr().map(|a| a.ip())) {
            let _ = request.respond(Response::from_string("").with_status_code(403));
            continue;
        }
        // 화면 자체에는 아무 정보도 없다. 정보와 명령은 토큰이 맞아야 한다
        if path == "/" {
            // 빌드가 같으면 폰이 가진 것을 그대로 쓰게 한다(304). 새로 받을 때는 압축해서 보낸다
            let tag = page_tag();
            if request.headers().iter().any(|h| h.field.equiv("If-None-Match") && h.value.as_str() == tag) {
                let _ = request.respond(Response::empty(304).with_header(Header::from_bytes("ETag", tag).unwrap()));
                continue;
            }
            let page = packed(&request, include_str!("../assets/remote.html"), "text/html; charset=utf-8").with_header(Header::from_bytes("Cache-Control", "no-cache").unwrap()).with_header(Header::from_bytes("ETag", tag).unwrap());
            std::thread::spawn(move || {
                let _ = request.respond(page);
            });
            continue;
        }
        // 앱 아이콘과 빈 화면의 그림. 정보가 없어 토큰 없이 준다 (홈 화면에 추가할 때 폰이 토큰 없이 받아 간다)
        if path == "/icon.png" || path == "/mascot.png" {
            let bytes: &[u8] = if path == "/icon.png" { include_bytes!("../assets/remote-icon.png") } else { include_bytes!("../assets/remote-mascot.png") };
            let _ = request.respond(Response::from_data(bytes).with_header(Header::from_bytes("Content-Type", "image/png").unwrap()).with_header(Header::from_bytes("Cache-Control", "max-age=86400").unwrap()));
            continue;
        }
        let given = request.headers().iter().find(|h| h.field.equiv("x-julgi-token")).map(|h| h.value.as_str().to_owned()).or_else(|| param(&url, "t").map(str::to_owned));
        if given.as_deref() != Some(token) && !same_owner(request.remote_addr().map(|a| a.ip())) {
            let _ = request.respond(json("{\"error\":\"token\"}".into(), 401));
            continue;
        }
        // 터미널 보기는 연결을 붙든 채 계속 보내니 따로 돌린다
        if path == "/api/term" {
            let num = |key: &str| param(&url, key).and_then(|v| v.parse::<u32>().ok());
            let of = param(&url, "of").map(|k| k.replace("%3A", ":").replace("%3a", ":"));
            match (num("pty"), num("cols"), num("rows")) {
                // 번호가 다른 세션의 것이 됐다. 없는 터미널이라고 답하면 폰이 새 번호를 찾아 다시 연다
                (Some(id), Some(_), Some(_)) if of.is_some() && !shown_session("pty", &id.into()).is_some_and(|s| same_session(&s, of.as_deref())) => drop(request.respond(json("{\"error\":\"moved\"}".into(), 404))),
                (Some(id), Some(cols @ 20..=300), Some(rows @ 5..=200)) => drop(std::thread::spawn(move || stream(request, id, cols as u16, rows as u16))),
                _ => drop(request.respond(json("{\"error\":\"size\"}".into(), 400))),
            }
            continue;
        }
        // 세션이 올린 PR의 변경. gh가 몇 초 걸려 다른 요청을 막지 않게 따로 돌린다. 맥이 폰에 보여 준 세션의 PR만
        if path == "/api/prdiff" {
            let key = serde_json::Value::String(param(&url, "key").map(|k| k.replace("%3A", ":").replace("%3a", ":")).unwrap_or_default());
            let pr = shown_session("key", &key).map(|s| s["pr"].clone()).filter(|pr| pr["repo"].is_string());
            drop(std::thread::spawn(move || {
                let reply = match pr.and_then(|pr| Some((pr["repo"].as_str()?.to_owned(), pr["number"].as_u64()?))) {
                    Some((repo, number)) => match crate::github::pr_diff(repo.clone(), number) {
                        Ok(full) => {
                            let (diff, rest) = trimmed(&full);
                            zjson(&request, serde_json::json!({ "diff": diff, "cut": diff.len() < full.len(), "rest": rest, "branch": format!("{repo} #{number}") }).to_string(), 200)
                        }
                        Err(e) => json(serde_json::json!({ "error": e }).to_string(), 502),
                    },
                    None => json("{\"error\":\"no pr\"}".into(), 404),
                };
                let _ = request.respond(reply);
            }));
            continue;
        }
        // 지난 답. 기록이 커서 읽는 데 시간이 걸릴 수 있어 따로 돌린다. 맥이 폰에 보여 준 세션의 것만
        if path == "/api/turns" || path == "/api/digest" {
            let one = path == "/api/turns";
            let state: serde_json::Value = STATE.lock().ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            drop(std::thread::spawn(move || {
                let asked = body_json(&mut request);
                let turns = if one { serde_json::json!(turns_of_one(&state, &asked["key"])) } else { serde_json::json!(digest(&state, asked["repo"].as_str().unwrap_or(""))) };
                let reply = zjson(&request, serde_json::json!({ "turns": turns }).to_string(), 200);
                let _ = request.respond(reply);
            }));
            continue;
        }
        // 기록과 저장소를 읽는 것은 오래 걸릴 수 있다. 그동안 1초마다 오는 상태 요청이 밀리지 않게 따로 돌린다
        if path == "/api/reply" || path == "/api/steps" || path == "/api/diff" {
            let (id, key) = (param(&url, "id").unwrap_or("").to_owned(), param(&url, "key").map(|k| k.replace("%3A", ":").replace("%3a", ":")).unwrap_or_default());
            let fine = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
            let dir = if path == "/api/diff" { shown_session("key", &serde_json::Value::String(key)).and_then(|s| s["dir"].as_str().map(str::to_owned)) } else { None };
            let path = path.to_owned();
            drop(std::thread::spawn(move || {
                let reply = match path.as_str() {
                    // 세션 id는 글자와 숫자와 하이픈뿐이다. 경로로 쓰이니 다른 글자는 받지 않는다
                    "/api/reply" => zjson(&request, serde_json::json!({ "text": if fine { crate::ledger::last_reply(id).unwrap_or_default() } else { String::new() } }).to_string(), 200),
                    "/api/steps" => zjson(&request, serde_json::json!({ "steps": if fine { crate::ledger::steps(&id) } else { Vec::new() } }).to_string(), 200),
                    // 세션이 고친 것: 커밋하지 않은 것과 기본 브랜치에서 갈라진 뒤 커밋한 것
                    _ => match dir.and_then(crate::work::repo_changes) {
                        Some(changes) => zjson(&request, serde_json::to_string(&changes).unwrap_or_default(), 200),
                        None => json("{\"error\":\"no repo\"}".into(), 404),
                    },
                };
                let _ = request.respond(reply);
            }));
            continue;
        }
        if path == "/xterm.js" || path == "/xterm.css" || path == "/unicode11.js" {
            let (body, kind) = match path {
                "/xterm.js" => (include_str!("../../node_modules/@xterm/xterm/lib/xterm.js"), "text/javascript"),
                "/unicode11.js" => (include_str!("../../node_modules/@xterm/addon-unicode11/lib/addon-unicode11.js"), "text/javascript"),
                _ => (include_str!("../../node_modules/@xterm/xterm/css/xterm.css"), "text/css"),
            };
            // 크다. 느린 폰이 받는 동안 다른 요청이 기다리지 않게 따로 돌린다
            std::thread::spawn(move || {
                let out = packed(&request, body, kind).with_header(Header::from_bytes("Cache-Control", "max-age=86400").unwrap());
                let _ = request.respond(out);
            });
            continue;
        }
        // 그림은 크고 폰의 망은 느리다. 받는 동안 다른 요청이 기다리지 않게 따로 돌린다
        if *request.method() == Method::Post && path == "/api/upload" {
            std::thread::spawn(move || {
                let reply = upload(&mut request, &url);
                let _ = request.respond(reply);
            });
            continue;
        }
        // 폰이 보낸 명령은 본문이 다 와야 읽힌다. 망이 멈춘 폰의 본문을 기다리느라 상태 요청까지 밀리지 않게,
        // 명령은 한 줄로 선 일꾼에게 넘긴다. 한 줄이라 키를 누른 순서는 그대로다 (본문 읽기는 아래에서 따로 한다)
        let post = *request.method() == Method::Post;
        let job = move |request: tiny_http::Request, body: String| {
            let path = url.split('?').next().unwrap_or("");
            let reply = match (request.method(), path) {
                // 세션 하나가 지금 그리는 화면 글. 맥이 폰에 보여 준 세션의 것만
                (Method::Get, "/api/now") => {
                    let key = serde_json::Value::String(param(&url, "key").map(|k| k.replace("%3A", ":").replace("%3a", ":")).unwrap_or_default());
                    let now = shown_session("key", &key).and_then(|s| s["now"].as_str().map(str::to_owned)).unwrap_or_default();
                    zjson(&request, serde_json::json!({ "now": now }).to_string(), 200)
                }
                (Method::Get, "/api/state") => {
                    // 폰에 집 맥, 회사 맥처럼 여럿을 걸어 두면 화면만으로는 어느 맥인지 모른다. 맥 이름을 같이 준다
                    let mut state: serde_json::Value = STATE.lock().ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_else(|| serde_json::json!({}));
                    let age = PUBLISHED.lock().ok().and_then(|at| at.map(|t| t.elapsed().as_millis() as u64)).unwrap_or(0);
                    let mut tag = String::new();
                    // 세션이 지금 그리는 화면 글(now)은 상태에 싣지 않는다. 폰이 보고 있는 세션의 것만 /api/now 로 따로 받는다.
                    // 일하는 세션의 화면 글은 매초 바뀌어서, 상태에 실으면 달라진 것이 없는데도 상태 전체를 매번 다시 보내게 된다
                    for one in state["sessions"].as_array_mut().into_iter().flatten() {
                        if one["now"].as_str().is_some_and(|now| !now.is_empty()) {
                            one["now"] = "".into();
                        }
                    }
                    if let Some(map) = state.as_object_mut().filter(|m| !m.is_empty()) {
                        map.insert("mac".into(), mac_name().into());
                        // 폰이 띄워 둔 화면이 지금 빌드의 것인지 알게 한다. 다르면 폰이 새로 고치라고 알린다
                        map.insert("page".into(), page_tag().into());
                        // 맥의 Julgi가 켜질 때마다 다른 값. 터미널 번호는 켤 때마다 다시 매겨서, 이 값이 같을 때만 같은 번호가 같은 터미널이다
                        map.insert("boot".into(), boot().into());
                        // 내보낸 때(at)와 나이(age)만 다르면 같은 상태다. 폰이 가진 것과 같으면 본문 없이 나이만 알려 준다.
                        // 상태는 1초마다 묻는 것이라, 달라진 것이 없을 때까지 수십 KB를 다시 보내면 폰의 데이터와 배터리를 쓴다
                        let at = map.remove("at");
                        tag = same_tag(&serde_json::Value::Object(map.clone()).to_string());
                        if let Some(at) = at {
                            map.insert("at".into(), at);
                        }
                        map.insert("age".into(), age.into());
                    }
                    let extra = |r: Response<std::io::Cursor<Vec<u8>>>| r.with_header(Header::from_bytes("ETag", tag.as_str()).unwrap()).with_header(Header::from_bytes("X-Age", age.to_string()).unwrap());
                    if !tag.is_empty() && request.headers().iter().any(|h| h.field.equiv("If-None-Match") && h.value.as_str() == tag) {
                        extra(Response::from_data(Vec::new()).with_status_code(304))
                    } else if tag.is_empty() {
                        zipped(&request, state.to_string(), 200)
                    } else {
                        extra(zipped(&request, state.to_string(), 200))
                    }
                }
                // 아직 안 켜진 터미널을 켠다. Julgi는 다시 켜면 탭만 되살리고 터미널은 볼 때 켠다. 맥이 폰에 보여 준 세션만
                (Method::Post, "/api/start") => {
                    let value: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                    let ok = shown_session("key", &value["of"]).is_some() && APP.get().is_some_and(|app| app.emit("term-start", value["of"].as_str()).is_ok());
                    json(format!("{{\"ok\":{ok}}}"), if ok { 200 } else { 404 })
                }
                // 폰에서 누른 키. 지금 폰이 보고 있는 터미널에만 넣는다
                (Method::Post, "/api/keys") => {
                    let value: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                    let id = value["pty"].as_u64().unwrap_or(0) as u32;
                    let watched = TAPS.lock().ok().is_some_and(|taps| taps.get(&id).is_some_and(|tap| !tap.viewers.is_empty()));
                    let mine = value["of"].is_null() || shown_session("pty", &value["pty"]).is_some_and(|s| same_session(&s, value["of"].as_str()));
                    let ok = watched && mine && APP.get().is_some_and(|app| crate::pty_type(app, id, value["data"].as_str().unwrap_or("").as_bytes()));
                    json(format!("{{\"ok\":{ok}}}"), if ok { 200 } else { 409 })
                }
                // 고르기 단추와 멈추기. 터미널을 보고 있지 않아도 되는 대신, 맥이 보여 준 세션에 정해 둔 키만 넣는다
                (Method::Post, "/api/press") => {
                    let value: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                    let bytes: Option<&[u8]> = match value["key"].as_str().unwrap_or("") {
                        "esc" => Some(b"\x1b"),
                        "enter" => Some(b"\r"),
                        "mode" => Some(b"\x1b[Z"),
                        k if k.len() == 1 && k.as_bytes()[0].is_ascii_digit() && k != "0" => Some(k.as_bytes()),
                        _ => None,
                    };
                    // 고르기 번호는 폰이 본 고르기와 지금 맥 화면의 고르기가 같을 때만 넣는다. 그새 다른 물음으로 바뀌었으면 엉뚱한 답이 된다
                    let fresh = |s: &serde_json::Value| {
                        let now: Vec<&str> = s["choices"].as_array().map(|list| list.iter().filter_map(|c| c["label"].as_str()).collect()).unwrap_or_default();
                        value["sig"].is_null() || value["sig"].as_str() == Some(now.join("|").as_str())
                    };
                    let ok = match (bytes, shown_session("pty", &value["pty"])) {
                        (Some(bytes), Some(s)) if fresh(&s) && same_session(&s, value["of"].as_str()) => APP.get().is_some_and(|app| crate::pty_type(app, value["pty"].as_u64().unwrap_or(0) as u32, bytes)),
                        _ => false,
                    };
                    json(format!("{{\"ok\":{ok}}}"), if ok { 200 } else { 409 })
                }
                // 잠든 세션 깨우기. 맥이 폰에 보여 준 잠든 세션만
                (Method::Post, "/api/wake") => {
                    let value: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                    let id = value["id"].as_str().unwrap_or("");
                    let listed = STATE.lock().ok().and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()).is_some_and(|state| state["sleeping"].as_array().is_some_and(|list| list.iter().any(|s| s["id"] == id)));
                    let ok = listed && ask("wake", id, "1");
                    json(format!("{{\"ok\":{ok}}}"), if ok { 200 } else { 404 })
                }
                // 폰에서 읽은 답: [[세션 열쇠, 그 답이 끝난 때], ...]. 맥의 내 차례에서도 내린다
                (Method::Post, "/api/seen") => {
                    let value: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                    let items: Vec<_> = value["items"].as_array().into_iter().flatten().filter(|item| item[1].is_u64() && shown_session("key", &item[0]).is_some()).cloned().collect();
                    let ok = !items.is_empty() && ask("seen", "replies", &serde_json::Value::from(items).to_string());
                    json(format!("{{\"ok\":{ok}}}"), if ok { 200 } else { 404 })
                }
                (Method::Post, "/api/answer") | (Method::Post, "/api/new") => {
                    let value: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                    let target = value.get("target").and_then(|v| v.as_str()).unwrap_or("");
                    let text = value.get("text").and_then(|v| v.as_str()).unwrap_or("").trim();
                    if target.is_empty() || text.is_empty() {
                        json("{\"error\":\"empty\"}".into(), 400)
                    } else if path == "/api/answer" && shown_session("key", &value["target"]).is_none() {
                        // 그새 닫힌 세션이다. 받았다고 하면 폰이 쓴 글을 지운다
                        json("{\"error\":\"gone\"}".into(), 409)
                    } else if !first_time(value["id"].as_str().unwrap_or(""), true) {
                        json("{\"ok\":true}".into(), 200)
                    } else {
                        let ok = ask(if path == "/api/answer" { "answer" } else { "throw" }, target, text);
                        if !ok {
                            first_time(value["id"].as_str().unwrap_or(""), false);
                        }
                        json(format!("{{\"ok\":{ok}}}"), if ok { 200 } else { 500 })
                    }
                }
                _ => json("{\"error\":\"not found\"}".into(), 404),
            };
            // 답을 쓰는 일은 따로 돌린다. 망이 멈춘 폰 하나가 받는 동안 다른 요청이 기다리지 않게. 명령을 다루는 순서는 위에서 이미 정해졌다
            std::thread::spawn(move || {
                let _ = request.respond(reply);
            });
        };
        if post {
            // 본문은 요청마다 따로 읽는다. 일꾼은 온 차례대로 그 본문을 기다리되 20초까지만 기다린다(폰이 보내기를 포기하는 시간과 같다).
            // 망이 끊긴 폰의 본문은 끝내 오지 않을 수 있고, 그것을 마냥 기다리면 그 뒤의 답과 키 입력이 전부 멈춘다
            let (read, body) = std::sync::mpsc::sync_channel(1);
            std::thread::spawn(move || {
                let mut text = String::new();
                let _ = request.as_reader().take(40_000).read_to_string(&mut text);
                let _ = read.send((request, text));
            });
            let _ = posts.send(Box::new(move || {
                if let Ok((request, text)) = body.recv_timeout(Duration::from_secs(20)) {
                    job(request, text)
                }
            }));
        } else {
            job(request, String::new());
        }
    }
}

/// 폰용 화면을 켠다. 돌려주는 값: 폰에서 열 주소(토큰 포함). Tailscale이 꺼져 있으면 주소 자리에 안내가 들어간다
#[tauri::command(async)]
pub fn remote_start(port: u16) -> Result<String, String> {
    let token = token();
    if STARTED.get().is_none() {
        let server = Server::http(("0.0.0.0", port)).map_err(|e| say(&format!("{port}번 포트를 열지 못했다: {e}"), &format!("Could not open port {port}: {e}")))?;
        let _ = STARTED.set(port);
        let held = token.clone();
        // 요청 하나를 처리하다 panic이 나도 폰 화면이 죽지 않게 다시 받기 시작한다
        std::thread::spawn(move || while std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| serve(&server, &held))).is_err() {});
    }
    ON.store(true, Ordering::Relaxed);
    let port = *STARTED.get().unwrap_or(&port);
    Ok(match tailnet_ip() {
        Some(ip) => format!("http://{}:{port}/?t={token}", tailnet_name().unwrap_or(ip)),
        None => say(&format!("Tailscale이 꺼져 있다. 켜면 여기에 주소가 나온다 (이 맥에서는 http://127.0.0.1:{port}/?t={token})"), &format!("Tailscale is off. Turn it on and the address appears here (on this Mac: http://127.0.0.1:{port}/?t={token})")),
    })
}

#[tauri::command]
pub fn remote_stop() {
    ON.store(false, Ordering::Relaxed);
}

/// 폰에 보여 줄 지금 상태. 앱이 몇 초마다 넘긴다
#[tauri::command]
pub fn remote_publish(state: String) {
    if let Ok(mut held) = STATE.lock() {
        *held = state;
    }
    if let Ok(mut at) = PUBLISHED.lock() {
        *at = Some(std::time::Instant::now());
    }
}

/// 앱이 마지막으로 상태를 넘긴 때. 폰은 이것으로 앱이 멈췄는지 본다(폰과 맥의 시계 차이와 상관없다)
static PUBLISHED: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/// 같은 Tailscale 계정의 다른 맥 가운데 폰에서 보기를 켠 것들: (맥 이름, 주소). 스페이스에 저절로 올라온다.
/// 주소에 토큰은 없다. 그 맥이 이 맥을 같은 계정으로 알아보고 들인다(same_owner)
#[tauri::command(async)]
pub fn spaces_find(port: u16) -> Vec<(String, String)> {
    let Some(status) = tailnet_status() else { return Vec::new() };
    let me = status["Self"]["UserID"].as_u64();
    let peers: Vec<(String, String)> = status["Peer"]
        .as_object()
        .map(|peers| {
            peers
                .values()
                .filter(|p| p["Online"].as_bool() == Some(true) && p["OS"] == "macOS" && p["UserID"].as_u64() == me)
                .filter_map(|p| Some((p["TailscaleIPs"][0].as_str()?.to_owned(), p["DNSName"].as_str().unwrap_or("").trim_end_matches('.').to_owned())))
                .collect()
        })
        .unwrap_or_default();
    let asks: Vec<_> = peers.into_iter().map(|(ip, dns)| std::thread::spawn(move || peer_mac(&ip, port).map(|name| (name, format!("http://{}:{port}/", if dns.is_empty() { &ip } else { &dns }))))).collect();
    asks.into_iter().filter_map(|ask| ask.join().ok().flatten()).collect()
}

/// 그 맥의 폰에서 보기에 물어 맥 이름을 받는다. 꺼져 있거나 들이지 않으면 None
fn peer_mac(ip: &str, port: u16) -> Option<String> {
    let addr = format!("{ip}:{port}").parse().ok()?;
    let mut conn = std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(1500)).ok()?;
    conn.set_read_timeout(Some(Duration::from_secs(3))).ok()?;
    write!(conn, "GET /api/state HTTP/1.1\r\nHost: {ip}\r\nConnection: close\r\n\r\n").ok()?;
    let mut reply = String::new();
    conn.read_to_string(&mut reply).ok()?;
    let (head, body) = reply.split_once("\r\n\r\n")?;
    if !head.starts_with("HTTP/1.1 200") {
        return None;
    }
    let state: serde_json::Value = serde_json::from_str(body).ok()?;
    Some(state["mac"].as_str().filter(|n| !n.is_empty()).unwrap_or(ip).to_owned())
}
