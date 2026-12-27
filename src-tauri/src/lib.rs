mod argo;
mod ci;
mod github;
mod gitlab;
mod habits;
pub mod hold;
mod jira;
mod datadog;
mod lang;
mod ledger;
mod remote;
mod skills;
mod tokens;
mod usage;
mod work;

use lang::say;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::PathBuf,
    sync::Mutex,
    thread,
    time::UNIX_EPOCH,
};

use tauri::{
    ipc::{Channel, Response},
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State,
};

/// 터미널 하나. 터미널은 앱 밖의 지킴이(hold.rs)가 쥐고 있고, 앱은 거기에 붙은 줄만 쥔다
struct Session {
    link: hold::Link,
    /// 다시 붙은 직후에는 화면이 보내는 입력을 버린다. 돌려받은 지난 화면 속의 물음(커서 위치 등)에 xterm이 답하는데,
    /// 그 답이 돌고 있는 프로그램에 글자로 들어간다
    mute: Option<std::time::Instant>,
}

#[derive(Default)]
struct Ptys(Mutex<HashMap<u32, Session>>);

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn data_dir() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into())).join(".julgi")
}

fn state_dir() -> PathBuf {
    data_dir().join("state")
}

/// 로그인 셸을 pty에 띄우고, 출력은 바이트 그대로 채널로 보낸다.
/// command가 있으면 셸 대신 그 명령을 로그인 셸 환경에서 돌린다 (끝나면 pty도 끝난다).
/// 한글이 읽기 경계에서 잘려도 xterm이 이어 붙이도록 문자열로 바꾸지 않는다.
#[tauri::command]
fn pty_spawn(
    app: AppHandle,
    state: State<Ptys>,
    id: u32,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    command: Option<String>,
    strip_env: Option<Vec<String>>,
    fallback_dir: Option<String>,
    on_data: Channel<Response>,
) -> Result<(), String> {
    // 같은 대화를 다른 앱이나 창의 Claude Code가 이미 이어 쓰고 있으면 여기서 또 이어 열지 않는다.
    // 둘이 같은 기록에 번갈아 쓰면 대화가 두 갈래로 갈라지고 서로 상대가 한 일을 모른다. 이어 여는 길은 모두 여기를 지난다
    if let Some(id) = command.as_deref().and_then(resumed_id) {
        // 언제 어느 세션을 이어 열었는지 남긴다. 대화가 갈라졌을 때 누가 열었는지 기록으로 맞춰 본다
        let busy = sessions_elsewhere().iter().any(|s| s == id);
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        // 막힌 동안은 화면이 몇 초마다 다시 열어 보니, 같은 세션이 연달아 막힌 것은 한 번만 적는다
        static LAST_BLOCKED: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());
        let mut last = LAST_BLOCKED.lock().unwrap_or_else(|e| e.into_inner());
        if !busy || *last != id {
            log_line(format!("resume {id} at={now} {}", if busy { "blocked: open elsewhere" } else { "ok" }));
        }
        *last = if busy { id.to_owned() } else { String::new() };
        drop(last);
        if busy {
            // 화면은 "BUSY:<앱 이름>"을 보고 안내를 띄우고, 저쪽이 닫힐 때까지 몇 초마다 다시 열어 본다
            return Err(format!("BUSY:{}", owners_elsewhere(id).1));
        }
    }
    // 그 세션을 쥔 지킴이가 살아 있으면(앱만 꺼졌다 켜진 것이다) 새로 띄우지 않고 거기에 다시 붙는다
    let name = command.as_deref().and_then(session_name).unwrap_or(hold::SHELL).to_owned();
    if name != hold::SHELL {
        if let Some(sock) = hold::find(&name) {
            match hold::attach(&sock) {
                Ok((mut link, reader)) => {
                    let _ = link.resize(cols, rows);
                    log_line(format!("reattach {name}"));
                    // 첫 입력으로 넣으려던 글이 있으면 돌고 있는 세션에 붙여 넣는다. 그냥 붙기만 하면 그 글이 사라진다.
                    // 지난 화면을 읽기 시작한 뒤에 보낸다. 먼저 보내면 지킴이는 화면을 보내느라, 앱은 글을 보내느라 서로 기다린다
                    let prompt = command.as_deref().and_then(prompt_file).and_then(|path| std::fs::read_to_string(path).ok());
                    adopt(app.clone(), &state, id, link, reader, on_data, true);
                    if let Some(text) = prompt {
                        thread::spawn(move || {
                            thread::sleep(std::time::Duration::from_millis(300));
                            pty_type(&app, id, format!("\x1b[200~{text}\x1b[201~").as_bytes());
                            thread::sleep(std::time::Duration::from_millis(400));
                            pty_type(&app, id, b"\r");
                        });
                    }
                    return Ok(());
                }
                // 다른 Julgi(개발판 등)가 붙어 쓰고 있다
                Err(why) if why == "BUSY" => return Err("BUSY:Julgi".into()),
                Err(_) => {}
            }
        }
    }

    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    // macOS의 터미널 앱들처럼 /usr/bin/login을 거쳐 셸을 띄운다. 그래야 터미널 안의 프로그램이
    // 보호된 폴더에 접근할 때 권한 확인이 이 앱 이름으로 제대로 뜬다.
    // -f 다시 인증하지 않음, -l 홈으로 옮기지 않음, -p 환경 유지, -q 안내문 생략
    let user = std::env::var("USER").unwrap_or_default();
    let mut argv: Vec<String> = if cfg!(target_os = "macos") && !user.is_empty() && std::path::Path::new("/usr/bin/login").exists() {
        ["/usr/bin/login", "-flpq", &user, "/bin/bash", "--noprofile", "--norc", "-p", "-c", r#"export SHELL="$1"; shift; exec -l -- "$@""#, "julgi-login", &shell, &shell, "-l"].map(str::to_owned).to_vec()
    } else {
        vec![shell.clone(), "-l".into()]
    };
    if let Some(command) = command {
        argv.extend(["-i".into(), "-c".into(), command]);
    }
    // 사라진 폴더(지운 워크트리 등)의 세션은 Julgi의 기본 폴더에서 연다. 홈에서 열면 Claude Code가 홈을 믿느냐고 묻는다.
    // 대화는 폴더와 상관없이 ID로 이어진다
    let cwd = cwd.filter(|dir| std::path::Path::new(dir).is_dir()).unwrap_or_else(|| default_dir(fallback_dir));
    // 세션의 훅이 ~/.julgi/state/$JULGI_TERM에 지금 상태를 적는다. 그 이름은 지킴이가 제 이름으로 정한다
    let mut envs = vec![("TERM", "xterm-256color".to_owned()), ("COLORTERM", "truecolor".to_owned()), ("TERM_PROGRAM", "Julgi".to_owned())];
    if std::env::var("LANG").is_err() {
        envs.push(("LANG", "en_US.UTF-8".to_owned()));
    }
    // Julgi를 다른 도구 안에서 띄웠을 때 그 도구가 심은 변수가 새 셸로 새지 않게 한다.
    // Claude Code의 것은 늘 지우고, 나머지는 설정(stripEnv)에 적힌 앞머리로 지운다.
    let strip = strip_env.unwrap_or_default();
    let gone: Vec<String> = std::env::vars().map(|(key, _)| key).filter(|key| key.starts_with("CLAUDE") || strip.iter().any(|prefix| !prefix.is_empty() && key.starts_with(prefix.as_str()))).collect();

    let sock = hold::start(&name, cols, rows, &cwd, &argv, &envs, &gone)?;
    let (link, reader) = hold::attach(&sock)?;
    adopt(app, &state, id, link, reader, on_data, false);
    Ok(())
}

/// 지킴이에 붙은 줄을 이 번호의 터미널로 삼고, 거기서 나오는 출력을 화면으로 보낸다
fn adopt(app: AppHandle, state: &State<Ptys>, id: u32, link: hold::Link, mut reader: std::os::unix::net::UnixStream, on_data: Channel<Response>, again: bool) {
    thread::spawn(move || {
        let mut buf = [0u8; 16384];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => {
                    remote::gone(id);
                    let _ = app.emit("pty-exit", id);
                    break;
                }
                Ok(n) => {
                    remote::feed(id, &buf[..n]);
                    if on_data.send(Response::new(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
            }
        }
    });
    state.0.lock().unwrap().insert(id, Session { link, mute: again.then(|| std::time::Instant::now() + std::time::Duration::from_secs(2)) });
    remote::sized(id);
}

/// 명령이 이어 열거나 새로 여는 세션의 ID. 지킴이의 이름이 된다. 갈라 여는 것(--fork-session)은 새로 받은 ID(--session-id)가 이름이다
fn session_name(command: &str) -> Option<&str> {
    let fork = command.contains("--fork-session");
    let mut words = command.split_whitespace();
    while let Some(word) = words.next() {
        if word == "--session-id" || (!fork && matches!(word, "--resume" | "-r")) {
            return words.next().filter(|id| id.len() == 36 && id.matches('-').count() == 4);
        }
    }
    None
}

/// 화면이 프로그램의 물음에 알아서 보내는 답인가(커서 위치, 장치 정보, 색, 모드 상태). 친 글자·Enter·방향키·붙여넣기는 아니다
fn auto_reply(data: &str) -> bool {
    let b = data.as_bytes();
    let last = b.last().copied().unwrap_or(0);
    b.starts_with(b"\x1b]") || b.starts_with(b"\x1bP") || (b.starts_with(b"\x1b[") && b.len() > 3 && matches!(last, b'R' | b'c' | b'y' | b'n' | b't')) || (b.starts_with(b"\x1b[?") && last == b'u')
}

#[cfg(test)]
mod name_tests {
    #[test]
    fn a_fork_is_named_by_its_new_id() {
        let (new, old) = ("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222");
        assert_eq!(super::session_name(&format!("claude --resume {old} --settings x")), Some(old));
        assert_eq!(super::session_name(&format!("claude --session-id {new} --settings x --resume {old} --fork-session")), Some(new));
        assert_eq!(super::session_name("zsh -l"), None);
    }

    #[test]
    fn only_the_screens_own_answers_are_dropped_after_reattach() {
        for answer in ["\x1b[12;40R", "\x1b[?62;4c", "\x1b[>0;276;0c", "\x1b]11;rgb:0000/0000/0000\x07", "\x1b[?2026;2$y", "\x1b[?1u"] {
            assert!(super::auto_reply(answer), "{answer:?}");
        }
        for typed in ["a", "c", "\r", "\x1b[A", "\x1b[200~hi\x1b[201~", "\x1b", "\x1b\r", "한", "\x03"] {
            assert!(!super::auto_reply(typed), "{typed:?}");
        }
    }
}

/// 명령 끝에 첫 입력으로 붙인 글 파일: `… "$(cat '<경로>')"`
fn prompt_file(command: &str) -> Option<&str> {
    command.strip_suffix("')\"")?.rsplit_once("\"$(cat '").map(|(_, path)| path)
}

/// 폰이 터미널을 보는 동안 그 크기를 폰에 맞추고, 다 보면 맥 크기로 되돌린다 (remote.rs)
pub(crate) fn pty_size(app: &AppHandle, id: u32, cols: u16, rows: u16) {
    if let Some(session) = app.state::<Ptys>().0.lock().unwrap().get_mut(&id) {
        let _ = session.link.resize(cols, rows);
    }
}

/// 폰에서 누른 키를 터미널에 넣는다 (remote.rs)
pub(crate) fn pty_type(app: &AppHandle, id: u32, data: &[u8]) -> bool {
    app.state::<Ptys>().0.lock().unwrap().get_mut(&id).is_some_and(|session| session.link.write(data).is_ok())
}

#[tauri::command]
fn pty_write(state: State<Ptys>, id: u32, data: String) -> Result<(), String> {
    let mut map = state.0.lock().unwrap();
    let session = map.get_mut(&id).ok_or_else(|| say("세션 없음", "No such session"))?;
    // 다시 붙은 직후에는 지난 화면이 다시 그려지면서 화면이 그 안의 옛 물음에 답을 보낸다. 그 답만 버리고 내가 친 것은 보낸다
    if session.mute.is_some_and(|until| std::time::Instant::now() < until) && auto_reply(&data) {
        return Ok(());
    }
    session.link.write(data.as_bytes()).map_err(err)
}

#[tauri::command]
fn pty_resize(state: State<Ptys>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    // 폰이 보는 중이면 맥 크기는 적어만 두고, 폰이 나가면 그때 되돌린다
    if !remote::sized(id) {
        return Ok(());
    }
    let mut map = state.0.lock().unwrap();
    let session = map.get_mut(&id).ok_or_else(|| say("세션 없음", "No such session"))?;
    // 안의 프로그램이 막 끝난 터미널이면 줄이 끊겨 있다. 크기를 못 바꾼 것은 오류로 치지 않는다
    let _ = session.link.resize(cols, rows);
    Ok(())
}

#[tauri::command]
fn pty_kill(state: State<Ptys>, id: u32) {
    if let Some(mut session) = state.0.lock().unwrap().remove(&id) {
        session.link.kill();
        let _ = std::fs::remove_file(state_dir().join(&session.link.stem));
    }
    remote::gone(id);
}

/// 살아 있는 터미널마다 훅이 적어 둔 상태와 그 시각. 훅이 없는 터미널(셸)은 빠진다.
/// 터미널마다 그 안에서 도는 프로세스 전부(셸, claude, 그 자식들)가 쓰는 메모리(KB, 스왑으로 밀려난 것까지)와 CPU(%),
/// 그리고 그 안의 claude가 지금 쓰는 세션과 그것이 뜬 때, 하는 일
#[tauri::command(async)]
fn term_load(state: State<Ptys>) -> HashMap<u32, (u64, f32, Option<(String, u64, String)>)> {
    let roots: Vec<(u32, u32)> = state.0.lock().unwrap().iter().map(|(id, s)| (*id, s.link.pid)).collect();
    let Ok(out) = std::process::Command::new("ps").args(["-axo", "pid=,ppid=,rss=,pcpu="]).output() else { return HashMap::new() };
    // pid → (부모, 메모리, CPU)
    let mut rows: HashMap<u32, (u32, u64, f32)> = HashMap::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let mut cols = line.split_whitespace();
        let (Some(pid), Some(ppid), Some(rss), Some(cpu)) = (cols.next(), cols.next(), cols.next(), cols.next()) else { continue };
        if let (Ok(pid), Ok(ppid)) = (pid.parse(), ppid.parse()) {
            rows.insert(pid, (ppid, rss.parse().unwrap_or(0), cpu.parse().unwrap_or(0.0)));
        }
    }
    let mut kids: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, (ppid, _, _)) in &rows {
        kids.entry(*ppid).or_default().push(*pid);
    }
    let mut out = HashMap::new();
    for (id, root) in roots {
        let (mut rss, mut cpu) = (0u64, 0f32);
        let mut live = None;
        let mut stack = vec![root];
        while let Some(pid) = stack.pop() {
            if let Some((_, r, c)) = rows.get(&pid) {
                rss += footprint_kb(pid).unwrap_or(*r);
                cpu += c;
            }
            // 부모를 먼저 보므로 처음 찾은 것이 터미널의 claude다. 그것이 띄운 claude는 그 아래에 있다
            live = live.or_else(|| ledger::live_session(pid));
            stack.extend(kids.get(&pid).into_iter().flatten().copied());
        }
        out.insert(id, (rss, cpu, live));
    }
    out
}

/// 프로세스가 정말 쓰는 메모리(KB). ps의 rss는 스왑으로 밀려나거나 압축된 것을 빼서, 쉬는 세션이 거의 안 쓰는 것처럼 보인다.
/// 활성 상태 보기의 "메모리"와 같은 값이다. 다른 사용자의 프로세스(login)는 읽지 못해 None
#[cfg(target_os = "macos")]
fn footprint_kb(pid: u32) -> Option<u64> {
    // SAFETY: 0으로 채운 rusage_info_v2를 넘기고, 커널은 그 판(V2)의 크기만큼만 쓴다
    unsafe {
        let mut info: libc::rusage_info_v2 = std::mem::zeroed();
        (libc::proc_pid_rusage(pid as i32, libc::RUSAGE_INFO_V2, (&raw mut info).cast()) == 0).then_some(info.ri_phys_footprint / 1024)
    }
}
#[cfg(not(target_os = "macos"))]
fn footprint_kb(_pid: u32) -> Option<u64> {
    None
}

#[tauri::command]
fn term_states(state: State<Ptys>) -> HashMap<u32, (String, u64)> {
    let mut out = HashMap::new();
    for (id, session) in state.0.lock().unwrap().iter() {
        let path = state_dir().join(&session.link.stem);
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        let since = std::fs::metadata(&path)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        out.insert(*id, (text.trim().to_owned(), since));
    }
    out
}

/// 화면 쪽 오류를 ~/.julgi/julgi.log에 남긴다.
#[tauri::command]
fn log_line(line: String) {
    use std::fs::OpenOptions;
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(data_dir().join("julgi.log")) {
        let _ = writeln!(f, "{line}");
    }
}

/// 창을 닫았다 열어도 열어 둔 세션과 칸 배치가 돌아오게 한다.
#[tauri::command]
fn layout_load() -> Option<String> {
    std::fs::read_to_string(data_dir().join("layout.json")).ok()
}

#[tauri::command]
fn layout_save(json: String) {
    let _ = std::fs::write(data_dir().join("layout.json"), json);
}

/// 갈아탈 때 새 세션에 넘길 인계 글을 파일로 둔다. 돌려주는 값은 그 경로.
#[tauri::command]
fn handoff_write(id: String, text: String) -> Result<String, String> {
    let dir = data_dir().join("handoff");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(format!("{id}.md"));
    std::fs::write(&path, text).map_err(err)?;
    Ok(path.to_string_lossy().into_owned())
}

/// ~/.julgi 아래의 파일만 가리키게 한다 (줄기 목록, 줄기 기억, 보낼 글, 보낸 기록).
fn data_file(name: &str) -> Result<PathBuf, String> {
    if name.starts_with('/') || name.split('/').any(|part| part.is_empty() || part == "..") {
        return Err(say(&format!("쓸 수 없는 이름: {name}"), &format!("Name not allowed: {name}")));
    }
    Ok(data_dir().join(name))
}

/// SQL 장부가 있는 레포들: ~/.julgi/sql-<레포>.jsonl 의 <레포>
#[tauri::command]
fn sql_ledgers() -> Vec<String> {
    let mut out: Vec<String> = std::fs::read_dir(data_dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|f| f.file_name().to_str()?.strip_prefix("sql-")?.strip_suffix(".jsonl").map(str::to_owned))
        .collect();
    out.sort();
    out
}

#[tauri::command]
fn data_read(name: String) -> Option<String> {
    std::fs::read_to_string(data_file(&name).ok()?).ok()
}

/// 줄기와 세션이 남긴 기억 전부. 파일 이름(줄기 id 또는 세션 id) → 글
#[tauri::command]
fn memory_load() -> HashMap<String, String> {
    let mut out = HashMap::new();
    for entry in std::fs::read_dir(data_dir().join("threads")).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|ext| ext == "md") {
            if let (Some(stem), Ok(text)) = (path.file_stem().and_then(|s| s.to_str()), std::fs::read_to_string(&path)) {
                out.insert(stem.to_string(), text);
            }
        }
    }
    out
}

/// 브레인의 노트 전부. 파일 이름(노트 id) → 글
#[tauri::command]
fn brain_load() -> HashMap<String, String> {
    let mut out = HashMap::new();
    for entry in std::fs::read_dir(data_dir().join("brain")).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|ext| ext == "md") {
            if let (Some(stem), Ok(text)) = (path.file_stem().and_then(|s| s.to_str()), std::fs::read_to_string(&path)) {
                out.insert(stem.to_string(), text);
            }
        }
    }
    out
}

/// 주어진 폴더들과 같은 곳에 놓인 git 레포들. 일한 적 없는 이웃 레포도 지도에 넣으려는 것이다.
/// 워크트리(.git이 파일인 것)는 본 레포와 같은 것이라 뺀다
#[tauri::command(async)]
fn git_siblings(paths: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for path in paths {
        let Some(parent) = PathBuf::from(&path).parent().map(PathBuf::from) else { continue };
        for entry in std::fs::read_dir(parent).into_iter().flatten().flatten() {
            let dir = entry.path();
            let name = dir.to_string_lossy().into_owned();
            if dir.join(".git").is_dir() && !out.contains(&name) {
                out.push(name);
            }
        }
    }
    out.sort();
    out
}

/// 창을 꺼내고 넣는 전역 키를 바꾼다. 설정에서 고치면 다시 켜지 않아도 바로 먹게 한다.
/// 키 이름이 틀렸거나 다른 앱이 쓰고 있으면 오류를 돌려준다
#[tauri::command]
fn set_hotkey(app: AppHandle, shortcut: String) -> Result<(), String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
    let keys = app.global_shortcut();
    keys.unregister_all().map_err(|e| e.to_string())?;
    if shortcut.is_empty() {
        return Ok(());
    }
    let parsed = shortcut.parse::<Shortcut>().map_err(|e| e.to_string())?;
    keys.register(parsed).map_err(|e| e.to_string())
}

/// macOS 알림을 띄운다. 창을 안 보고 있을 때 내 차례가 온 것을 알리려는 것이다
#[tauri::command(async)]
fn notify(app: tauri::AppHandle, title: String, body: String, sound: Option<bool>, sound_name: Option<String>) {
    // Julgi 이름으로 보낸다. osascript로 보내면 스크립트 편집기의 알림이 되어, 누르면 스크립트 편집기가 "무제" 문서로 열린다
    use tauri_plugin_notification::NotificationExt;
    let note = app.notification().builder().title(title).body(body);
    // 소리는 macOS에 든 알림음 이름 가운데서만 받는다
    const SOUNDS: [&str; 6] = ["Glass", "Ping", "Pop", "Tink", "Hero", "Submarine"];
    let name = sound_name.filter(|n| SOUNDS.contains(&n.as_str())).unwrap_or_else(|| "Glass".into());
    let _ = if sound == Some(true) { note.sound(name) } else { note }.show();
}

/// 내 차례 알림이 뜰 때 설정에 적어 둔 명령을 돌린다. 폰으로 알림을 보내는 도구(ntfy, 메신저 웹훅 등)를 잇는 자리다.
/// 제목과 내용은 명령 글에 끼워 넣지 않고 환경 변수(JULGI_TITLE, JULGI_BODY)로 넘긴다. 세션 이름에 든 글자가 셸 명령으로 읽히지 않게
#[tauri::command(async)]
fn notify_run(command: String, title: String, body: String) {
    if let Ok(mut child) = std::process::Command::new("/bin/sh").args(["-c", &command]).env("JULGI_TITLE", title).env("JULGI_BODY", body).stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn() {
        let _ = child.wait();
    }
}

/// 레포 하나를 훑어본 것: README 앞머리, 맨 위 폴더와 파일, 최근 커밋. 지도를 그릴 재료다
#[tauri::command(async)]
fn repo_peek(path: String) -> String {
    let dir = PathBuf::from(&path);
    let mut out = String::new();
    let mut names: Vec<String> = std::fs::read_dir(&dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| format!("{}{}", e.file_name().to_string_lossy(), if e.path().is_dir() { "/" } else { "" }))
        .filter(|n| !n.starts_with('.') || n == ".gitlab-ci.yml" || n == ".github/")
        .collect();
    names.sort();
    out.push_str(&format!("맨 위: {}\n", names.iter().take(60).cloned().collect::<Vec<_>>().join(" ")));
    // 한 레포에 앱이나 모듈이 여럿 든 경우(모노레포)는 둘째 층을 봐야 무엇이 들었는지 안다
    for name in names.iter().filter(|n| n.ends_with('/')).take(14) {
        let mut kids: Vec<String> = std::fs::read_dir(dir.join(name))
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.path().is_dir())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| !n.starts_with('.'))
            .collect();
        kids.sort();
        if !kids.is_empty() {
            out.push_str(&format!("  {name} 아래: {}\n", kids.iter().take(14).cloned().collect::<Vec<_>>().join(" ")));
        }
    }
    for readme in ["README.md", "readme.md", "README", "CLAUDE.md"] {
        if let Ok(text) = std::fs::read_to_string(dir.join(readme)) {
            out.push_str(&format!("\n[{readme}]\n{}\n", text.chars().take(2500).collect::<String>()));
        }
    }
    // 무엇으로 만든 것인지(서버인지 앱인지)는 빌드 파일에 드러난다
    for manifest in ["pubspec.yaml", "package.json", "go.mod", "settings.gradle", "settings.gradle.kts", "build.gradle", "build.gradle.kts", "pyproject.toml", "Cargo.toml"] {
        if let Ok(text) = std::fs::read_to_string(dir.join(manifest)) {
            out.push_str(&format!("\n[{manifest}]\n{}\n", text.lines().take(25).collect::<Vec<_>>().join("\n")));
        }
    }
    if let Ok(log) = std::process::Command::new("git").args(["-C", &path, "log", "-8", "--format=%s"]).output() {
        out.push_str(&format!("\n최근 커밋:\n{}", String::from_utf8_lossy(&log.stdout)));
    }
    out
}

/// 레포를 원격의 최신 상태로 맞춘다. 지도를 낡은 코드로 그리지 않으려는 것이다.
/// 늘 받아 오기(fetch)는 하고, 작업 폴더는 건드려도 안전할 때만 앞으로 당긴다:
/// 고친 파일이 없고, 기본 브랜치에 있고, 빨리 감기(fast-forward)로 되는 경우. 그 밖에는 그대로 두고 몇 커밋 뒤인지만 알린다.
/// 돌려주는 값: "당김 N" | "뒤처짐 N" | "최신" | "실패"
#[tauri::command(async)]
fn repo_sync(path: String) -> String {
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .arg("-C")
            .arg(&path)
            .args(args)
            // 비밀번호를 묻느라 멈춰 서지 않게 한다
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=8")
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned())
    };
    if git(&["fetch", "--quiet", "--prune", "origin"]).is_none() {
        return "실패".into();
    }
    let Some(branch) = git(&["rev-parse", "--abbrev-ref", "HEAD"]) else { return "실패".into() };
    let upstream = format!("origin/{branch}");
    let behind: u32 = git(&["rev-list", "--count", &format!("HEAD..{upstream}")]).and_then(|n| n.parse().ok()).unwrap_or(0);
    if behind == 0 {
        return "최신".into();
    }
    let default = git(&["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).map(|s| s.trim_start_matches("origin/").to_owned());
    let clean = git(&["status", "--porcelain"]).is_some_and(|s| s.is_empty());
    if clean && default.as_deref() == Some(branch.as_str()) && git(&["merge", "--ff-only", "--quiet", &upstream]).is_some() {
        return format!("당김 {behind}");
    }
    format!("뒤처짐 {behind}")
}

/// 이 레포의 코드에 다른 레포의 이름이 나오는 곳. 레포끼리 어떻게 이어지는지의 증거다.
/// 이름마다 그 이름이 나오는 파일 수와 앞의 몇 개를 적는다
#[tauri::command(async)]
fn repo_refs(path: String, names: Vec<String>) -> String {
    let mut out = String::new();
    for name in names {
        // 너무 짧은 이름은 아무 데나 걸려서 증거가 못 된다
        if name.len() < 5 {
            continue;
        }
        let Ok(found) = std::process::Command::new("git").args(["-C", &path, "grep", "-I", "-l", "-i", "-F", "-e", &name, "--", ".", ":!*.lock", ":!*.md"]).output() else { continue };
        let files: Vec<&str> = std::str::from_utf8(&found.stdout).unwrap_or("").lines().collect();
        if !files.is_empty() {
            out.push_str(&format!("{name}: 파일 {}개 ({})\n", files.len(), files.iter().take(4).cloned().collect::<Vec<_>>().join(", ")));
        }
    }
    out
}

/// ~/.julgi 아래의 파일 하나를 지운다
#[tauri::command]
fn data_remove(name: String) -> Result<(), String> {
    std::fs::remove_file(data_file(&name)?).map_err(err)
}

/// 세션이 julgi 명령으로 남긴 부탁을 가져오고 지운다. 한 부탁은 "명령\n세션\n대상\n본문"
#[tauri::command]
fn inbox_take() -> Vec<String> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(data_dir().join("inbox"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "req"))
        .collect();
    files.sort();
    files
        .into_iter()
        .filter_map(|path| {
            let text = std::fs::read_to_string(&path).ok();
            let _ = std::fs::remove_file(&path);
            text
        })
        .collect()
}

/// Julgi가 띄운 세션이 쓰는 julgi 명령과 스킬 묶음을 ~/.julgi에 깐다. 켤 때마다 덮어써서 앱과 같은 판을 유지한다.
/// 스킬은 지금 언어의 것을 같은 자리에 쓰고, julgi 명령이 읽을 언어 표시(lang)도 함께 적는다. 언어를 바꾸고 다시 켜면 바뀐다.
fn install_assets() {
    let ko = lang::is_ko();
    // (자리, 한국어 글, 영어 글)
    let files: [(&str, &str, &str); 11] = [
        ("bin/julgi", include_str!("../assets/julgi"), include_str!("../assets/julgi")),
        ("lang", "ko\n", "en\n"),
        ("plugin/.claude-plugin/plugin.json", include_str!("../assets/plugin/.claude-plugin/plugin.json"), include_str!("../assets/plugin-en/.claude-plugin/plugin.json")),
        ("plugin/skills/julgi-memory/SKILL.md", include_str!("../assets/plugin/skills/julgi-memory/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-memory/SKILL.md")),
        ("plugin/skills/julgi-send/SKILL.md", include_str!("../assets/plugin/skills/julgi-send/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-send/SKILL.md")),
        ("plugin/skills/julgi-find/SKILL.md", include_str!("../assets/plugin/skills/julgi-find/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-find/SKILL.md")),
        ("plugin/skills/julgi-wrap/SKILL.md", include_str!("../assets/plugin/skills/julgi-wrap/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-wrap/SKILL.md")),
        ("plugin/skills/julgi-brain/SKILL.md", include_str!("../assets/plugin/skills/julgi-brain/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-brain/SKILL.md")),
        ("plugin/skills/julgi-map/SKILL.md", include_str!("../assets/plugin/skills/julgi-map/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-map/SKILL.md")),
        ("plugin/skills/julgi-lead/SKILL.md", include_str!("../assets/plugin/skills/julgi-lead/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-lead/SKILL.md")),
        ("plugin/skills/julgi-sql/SKILL.md", include_str!("../assets/plugin/skills/julgi-sql/SKILL.md"), include_str!("../assets/plugin-en/skills/julgi-sql/SKILL.md")),
    ];
    for (name, text, en) in files {
        let text = if ko { text } else { en };
        let path = data_dir().join(name);
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(&path, text);
    }
    // 세션을 띄울 때 늘 가리키는 폴더들은 비어 있더라도 있어야 한다: 일감용 워크트리와 Julgi가 만든 스킬의 자리
    let _ = std::fs::create_dir_all(data_dir().join("worktrees"));
    let grown = data_dir().join("grown/.claude-plugin/plugin.json");
    if !grown.exists() {
        let _ = std::fs::create_dir_all(data_dir().join("grown/.claude-plugin"));
        let _ = std::fs::create_dir_all(data_dir().join("grown/skills"));
        let _ = std::fs::write(&grown, "{\n  \"name\": \"julgi-grown\",\n  \"description\": \"Julgi가 되풀이되는 일에서 만든 스킬\",\n  \"version\": \"1.0.0\"\n}\n");
    }
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(data_dir().join("bin/julgi"), std::fs::Permissions::from_mode(0o755));
}

/// 돌려주는 값은 쓴 파일의 경로
#[tauri::command]
fn data_write(name: String, text: String) -> Result<String, String> {
    let path = data_file(&name)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(err)?;
    }
    std::fs::write(&path, text).map_err(err)?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn data_append(name: String, line: String) -> Result<(), String> {
    use std::fs::OpenOptions;
    let mut file = OpenOptions::new().create(true).append(true).open(data_file(&name)?).map_err(err)?;
    writeln!(file, "{line}").map_err(err)
}

/// 보낼 곳이 애매할 때 작은 모델에게 한 번 묻는다. 도구도 설정도 없이 글만 주고받고,
/// 대화 기록도 남기지 않는다 (세션 목록이 지저분해지지 않게).
#[tauri::command(async)]
fn route_ask(system: String, prompt: String, model: Option<String>) -> Result<String, String> {
    // 모델 이름은 셸 명령에 들어가므로 글자와 숫자, 몇 가지 기호만 받는다
    let model = model.filter(|m| !m.is_empty() && m.chars().all(|c| c.is_ascii_alphanumeric() || "-._[]".contains(c))).unwrap_or_else(|| "haiku".into());
    // 지시문은 한국어로 두고, 영어일 때는 답만 영어로 쓰게 한다. 정해 둔 형식과 열쇠말은 그대로여야 화면이 읽는다
    let system = if lang::is_ko() {
        system
    } else {
        format!("{system}\n\nWrite every natural-language part of your answer in English. Keep any required format, labels, keywords and JSON keys exactly as the instructions specify, even where they are Korean.")
    };
    use std::process::{Command, Stdio};
    let dir = data_dir().join("router");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let mut cmd = Command::new(shell);
    cmd.args(["-l", "-c", r#"claude -p --model "$JULGI_MODEL" --no-session-persistence --setting-sources "" --tools "" --system-prompt "$JULGI_SYSTEM""#])
        .env("JULGI_SYSTEM", system)
        .env("JULGI_MODEL", model)
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, _) in std::env::vars() {
        if key.starts_with("CLAUDE") {
            cmd.env_remove(key);
        }
    }
    let mut child = cmd.spawn().map_err(err)?;
    child.stdin.take().ok_or_else(|| say("입력을 열지 못했다", "Could not open stdin"))?.write_all(prompt.as_bytes()).map_err(err)?;
    let out = child.wait_with_output().map_err(err)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// 내가 고치는 설정. 없으면 화면 쪽 기본값으로 돈다.
/// 레포가 드러나지 않는 일을 여는 기본 폴더. 없으면 만든다. 설정이 없으면 ~/julgi
#[tauri::command]
fn default_dir(path: Option<String>) -> String {
    let home = PathBuf::from(std::env::var("HOME").unwrap_or_default());
    let dir = match path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) if p == "~" => home.clone(),
        Some(p) if p.starts_with("~/") => home.join(&p[2..]),
        Some(p) => PathBuf::from(p),
        None => home.join("julgi"),
    };
    match std::fs::create_dir_all(&dir) {
        Ok(()) => dir.to_string_lossy().into_owned(),
        Err(_) => home.to_string_lossy().into_owned(),
    }
}

/// 지워진 워크트리처럼 이제 없는 폴더를 걸러 내려고 본다
#[tauri::command]
fn dirs_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| std::path::Path::new(p).is_dir()).collect()
}

/// 터미널에서 누른 경로가 실제로 있는 자리를 찾는다. 받은 후보를 차례로 보고, 없으면 `cwd`의 위 폴더들에 `rel`을 붙여 본다.
/// 세션이 옆 워크트리의 파일을 "레포이름/src/a.rs"처럼 부모 폴더 기준으로 적을 때가 있어서다. 홈 폴더 위로는 올라가지 않는다.
#[tauri::command]
fn path_find(first: String, rel: String, cwd: String) -> Option<String> {
    use std::path::Path;
    if Path::new(&first).exists() {
        return Some(first);
    }
    if rel.is_empty() || rel.starts_with('/') || rel.starts_with('~') {
        return None;
    }
    let home = home_dir();
    let mut dir = Path::new(&cwd).parent();
    while let Some(d) = dir {
        let hit = d.join(&rel);
        if hit.exists() {
            return Some(hit.to_string_lossy().into_owned());
        }
        if d == Path::new(&home) {
            break;
        }
        dir = d.parent();
    }
    None
}

/// 새 프로젝트의 폴더를 만들고 git 레포로 만든다. 돌려주는 값: 만든 폴더의 경로.
/// 이름은 영어 글자, 숫자, 점, 밑줄, 하이픈만 받는다(경로를 벗어나지 못하게). 이미 있는 이름이면 만들지 않는다.
#[tauri::command]
fn project_make(root: String, name: String) -> Result<String, String> {
    let plain = !name.is_empty() && name.len() <= 64 && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c));
    if !plain {
        return Err(format!("bad name: {name}"));
    }
    let root = match root.strip_prefix("~/") {
        Some(rest) => format!("{}/{rest}", home_dir()),
        None => root,
    };
    let dir = std::path::Path::new(&root).join(&name);
    if dir.exists() {
        return Err(format!("already exists: {}", dir.display()));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let init = std::process::Command::new("git").arg("init").arg("-q").current_dir(&dir).status();
    if !init.map(|s| s.success()).unwrap_or(false) {
        return Err("git init failed".into());
    }
    Ok(dir.to_string_lossy().into_owned())
}

/// Julgi 안에서 펴 볼 파일의 글. 폴더, 2MB 넘는 파일, 글이 아닌 파일(UTF-8이 아님)은 읽지 않는다. 그런 것은 부른 쪽이 밖의 앱으로 연다.
#[tauri::command]
fn file_read(path: String) -> Result<String, String> {
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 2_000_000 {
        return Err("not a small file".into());
    }
    String::from_utf8(std::fs::read(&path).map_err(|e| e.to_string())?).map_err(|_| "not text".into())
}

/// 그림 파일을 화면에 바로 넣을 수 있는 주소(data:)로 읽는다. 세션이 만든 스크린샷이나 그림을 Julgi 안에서 본다.
/// 확장자로 그림인지 가리고 8MB까지만 읽는다
#[tauri::command(async)]
fn file_image(path: String) -> Result<String, String> {
    use base64::Engine;
    let ext = std::path::Path::new(&path).extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => return Err("not an image".into()),
    };
    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 8_000_000 {
        return Err("not a small file".into());
    }
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(std::fs::read(&path).map_err(|e| e.to_string())?)))
}

/// 파일을 정해 둔 앱(편집기)으로 연다. `open -a <앱> <경로>`. 그 앱이 없으면 false를 돌려주고, 부른 쪽이 기본 앱으로 연다.
#[tauri::command]
fn path_open_with(path: String, app: String) -> bool {
    std::process::Command::new("/usr/bin/open").args(["-a", &app, &path]).status().map(|s| s.success()).unwrap_or(false)
}

/// Julgi가 띄우지 않았는데 떠 있는 Claude Code 프로세스의 세션 ID들.
/// `claude --resume <id>`처럼 ID를 달고 뜬 것만 알 수 있다. Julgi가 띄운 것은 상태 훅(.julgi/state)이 붙어 있어 가려낸다.
/// 명령에서 이어 여는 세션 ID를 꺼낸다 (`--resume <id>`)
/// 갈래(--fork-session)는 새 ID로 따로 쓰니 막지 않는다
fn resumed_id(command: &str) -> Option<&str> {
    if command.contains("--fork-session") {
        return None;
    }
    let mut words = command.split_whitespace();
    while let Some(word) = words.next() {
        if word == "--resume" || word == "-r" {
            return words.next().filter(|id| id.len() == 36 && id.matches('-').count() == 4);
        }
    }
    None
}

/// Julgi 밖에서 그 세션을 이어 쓰는 Claude Code 프로세스들과, 그걸 띄운 앱 이름(Orca, Terminal 같은). 모르면 빈 이름
fn owners_elsewhere(id: &str) -> (Vec<u32>, String) {
    let Ok(out) = std::process::Command::new("/bin/ps").args(["-axo", "pid=,ppid=,command="]).output() else { return (Vec::new(), String::new()) };
    let text = String::from_utf8_lossy(&out.stdout);
    let rows: Vec<(u32, u32, &str)> = text
        .lines()
        .filter_map(|l| {
            let (pid, rest) = l.trim().split_once(char::is_whitespace)?;
            let (ppid, cmd) = rest.trim_start().split_once(char::is_whitespace)?;
            Some((pid.parse().ok()?, ppid.parse().ok()?, cmd.trim()))
        })
        .collect();
    let pids: Vec<u32> = rows
        .iter()
        .filter(|(_, _, c)| c.starts_with("claude ") && !c.contains(".julgi/state") && c.split_whitespace().collect::<Vec<_>>().windows(2).any(|w| matches!(w[0], "--resume" | "-r" | "--session-id") && w[1] == id))
        .map(|r| r.0)
        .collect();
    // 부모를 따라 올라가며 처음 만나는 .app 이름
    let mut app = String::new();
    if let Some(&pid) = pids.first() {
        let mut at = pid;
        for _ in 0..12 {
            let Some(&(_, ppid, cmd)) = rows.iter().find(|r| r.0 == at) else { break };
            if let Some(end) = cmd.find(".app/") {
                app = cmd[..end].rsplit('/').next().unwrap_or("").to_owned();
                break;
            }
            if ppid <= 1 {
                break;
            }
            at = ppid;
        }
    }
    (pids, app)
}

/// 다른 곳(다른 앱이나 창)에서 그 세션을 이어 쓰는 Claude Code를 끈다. 사람이 "끄고 여기서 열기"를 눌렀을 때만 부른다.
/// 끄는 것은 그 프로세스뿐이고 대화 기록은 그대로 남는다. 끈 개수를 돌려준다
#[tauri::command]
fn session_kill_elsewhere(id: String) -> usize {
    let (pids, _) = owners_elsewhere(&id);
    for pid in &pids {
        let _ = std::process::Command::new("/bin/kill").args(["-TERM", &pid.to_string()]).status();
    }
    pids.len()
}

#[tauri::command]
fn sessions_elsewhere() -> Vec<String> {
    let Ok(out) = std::process::Command::new("/bin/ps").args(["-axo", "command"]).output() else { return Vec::new() };
    let mut ids = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        if !line.starts_with("claude ") || line.contains(".julgi/state") {
            continue;
        }
        let mut words = line.split_whitespace();
        while let Some(word) = words.next() {
            if word == "--resume" || word == "-r" || word == "--session-id" {
                if let Some(id) = words.next().filter(|id| id.len() == 36 && id.matches('-').count() == 4) {
                    ids.push(id.to_owned());
                }
            }
        }
    }
    ids
}

#[tauri::command]
fn config_load() -> Option<String> {
    std::fs::read_to_string(data_dir().join("config.json")).ok()
}

/// 내가 끈 것이다. 세션들도 같이 끝낸다. 앱이 죽거나 새 빌드로 바뀔 때는 여기를 지나지 않아 세션이 뒤에서 계속 돈다
#[tauri::command]
fn app_exit(app: AppHandle) {
    for session in app.state::<Ptys>().0.lock().unwrap().values_mut() {
        session.link.kill();
    }
    app.exit(0);
}

/// 앱이 꺼져 있는 동안에도 지킴이가 쥐고 돌린 세션들의 ID
#[tauri::command]
fn held_sessions() -> Vec<String> {
    hold::alive().into_iter().map(|(name, _)| name).filter(|name| name != hold::SHELL).collect()
}

/// 열린 세션의 ID가 바뀌었을 때 그 터미널을 새 ID로 찾게 한다
#[tauri::command(async)]
fn hold_rename(from: String, to: String) {
    hold::rename(&from, &to);
}

/// 열려 있는 세션(ids)의 것이 아닌데 아무도 붙어 있지 않은 터미널을 끝낸다. 켤 때 한 번 부른다
#[tauri::command(async)]
fn hold_keep(ids: Vec<String>) {
    hold::keep(&ids);
}

/// 껐다가 바로 다시 켠다. 언어처럼 켤 때 정해지는 설정을 바꿨을 때 쓴다. 열려 있던 세션은 켜지면서 이어진다
#[tauri::command]
fn app_restart(app: AppHandle) {
    app.restart();
}

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// 화면이 센 "나를 기다리는 세션 수"와 그 시각. 화면은 이미 읽은 답과 보고만 한 답을 빼고 센다
static FRONT_WAITING: Mutex<Option<(usize, std::time::Instant)>> = Mutex::new(None);

/// 화면이 10초마다, 그리고 수가 바뀔 때 알려 온다. 메뉴 막대와 독 배지가 같은 수를 보이게 한다
#[tauri::command]
fn tray_count(n: usize) {
    *FRONT_WAITING.lock().unwrap() = Some((n, std::time::Instant::now()));
}

/// 메뉴 막대 아이콘 옆에 기다리는 세션 수를 적는다. 창이 닫혀 있거나 가려져 있으면
/// 화면 쪽 타이머가 느려질 수 있어서, 화면에 기대지 않고 여기서 직접 센다.
fn watch_waiting(app: AppHandle) {
    thread::spawn(move || {
        let mut shown = usize::MAX;
        loop {
            thread::sleep(std::time::Duration::from_secs(2));
            let stems: Vec<String> = app.state::<Ptys>().0.lock().unwrap().values().map(|s| s.link.stem.clone()).collect();
            // 화면이 살아서 최근에 알려 온 수가 있으면 그것을 쓴다. 화면이 30초 넘게 조용하면(가려져 느려졌으면) 상태 파일을 직접 센다
            let front = FRONT_WAITING.lock().unwrap().filter(|(_, at)| at.elapsed() < std::time::Duration::from_secs(30)).map(|(n, _)| n);
            let waiting = front.unwrap_or_else(|| stems
                .iter()
                .filter(|stem| {
                    std::fs::read_to_string(state_dir().join(stem))
                        .is_ok_and(|state| matches!(state.trim(), "wait" | "ask"))
                })
                .count());
            if waiting != shown {
                shown = waiting;
                if let Some(tray) = app.tray_by_id("main") {
                    let _ = tray.set_title(if waiting == 0 { None } else { Some(waiting.to_string()) });
                }
            }
        }
    });
}

#[tauri::command]
fn home_dir() -> String {
    std::env::var("HOME").unwrap_or_else(|_| "/".into())
}

/// 자체 점검에 넘기는 값(JULGI_SELFTEST_로 시작하는 환경 변수만 읽는다)
#[tauri::command]
fn env_value(name: String) -> String {
    if name.starts_with("JULGI_SELFTEST_") { std::env::var(name).unwrap_or_default() } else { String::new() }
}

#[tauri::command]
fn env_flag(name: String) -> bool {
    std::env::var(name).is_ok()
}

/// 붙여넣을 내용. 클립보드에 그림이 있으면 임시 PNG로 저장해 그 경로를 돌려준다.
/// macOS 받아쓰기를 시작한다. 초점이 있는 글 칸(보내기 상자)에 말이 글로 들어간다.
/// 메뉴의 "받아쓰기 시작"과 같은 동작이라, 응답자 사슬로 보내서 받는 칸이 없으면 아무 일도 없다
#[tauri::command]
fn dictate(app: AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(|| unsafe {
        use objc2::runtime::{AnyClass, AnyObject, Bool};
        use objc2::{msg_send, sel};
        let Some(class) = AnyClass::get(c"NSApplication") else { return };
        let ns: *mut AnyObject = msg_send![class, sharedApplication];
        let none: *mut AnyObject = std::ptr::null_mut();
        let sent: Bool = msg_send![ns, sendAction: sel!(startDictation:), to: none, from: none];
        // 받아쓰기가 안 켜질 때 까닭을 보려고 남긴다: 받은 응답자가 있었는지와 그 종류
        let window: *mut AnyObject = msg_send![ns, keyWindow];
        let first: *mut AnyObject = if window.is_null() { none } else { msg_send![window, firstResponder] };
        let kind = if first.is_null() { "none".to_string() } else { (*first).class().name().to_string_lossy().into_owned() };
        log_line(format!("dictate sent={} first={kind}", sent.as_bool()));
    });
}

/// Claude Code는 붙여넣은 그림 경로를 첨부로 받는다.
#[tauri::command]
fn clipboard_paste() -> Result<String, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(err)?;
    if let Ok(image) = clipboard.get_image() {
        let millis = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(err)?
            .as_millis();
        let path = std::env::temp_dir().join(format!("julgi-paste-{millis}.png"));
        let file = std::fs::File::create(&path).map_err(err)?;
        let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), image.width as u32, image.height as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(err)?;
        writer.write_image_data(&image.bytes).map_err(err)?;
        return Ok(path.to_string_lossy().into_owned());
    }
    clipboard.get_text().map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// 지킴이로 뜬 것이면(`julgi --hold …`) 앱 대신 지킴이 일을 하고 끝난다
pub fn hold_main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|a| a == "--hold") {
        hold::main(&args[2..]);
    }
}

pub fn run() {
    let _ = std::fs::create_dir_all(state_dir());
    lang::init(config_load());
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        // 기본 메뉴에서 "창 닫기(⌘W)"를 빼고 종료는 화면에 먼저 묻는다.
        // 일하는 세션이 있는데 실수로 꺼 버리는 일을 막으려는 것이다.
        .menu(|app| {
            let quit = MenuItem::with_id(app, "quit", say("Julgi 종료", "Quit Julgi"), true, Some("CmdOrCtrl+Q"))?;
            Menu::with_items(
                app,
                &[
                    &Submenu::with_items(
                        app,
                        "Julgi",
                        true,
                        &[
                            &PredefinedMenuItem::about(app, None, None)?,
                            &PredefinedMenuItem::separator(app)?,
                            &PredefinedMenuItem::hide(app, None)?,
                            &PredefinedMenuItem::hide_others(app, None)?,
                            &PredefinedMenuItem::separator(app)?,
                            &quit,
                        ],
                    )?,
                    &Submenu::with_items(
                        app,
                        say("편집", "Edit"),
                        true,
                        &[
                            &PredefinedMenuItem::undo(app, None)?,
                            &PredefinedMenuItem::redo(app, None)?,
                            &PredefinedMenuItem::separator(app)?,
                            &PredefinedMenuItem::cut(app, None)?,
                            &PredefinedMenuItem::copy(app, None)?,
                            &PredefinedMenuItem::paste(app, None)?,
                            &PredefinedMenuItem::select_all(app, None)?,
                        ],
                    )?,
                    &Submenu::with_items(
                        app,
                        say("창", "Window"),
                        true,
                        &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::fullscreen(app, None)?],
                    )?,
                ],
            )
        })
        .on_menu_event(|app, event| {
            if event.id() == "quit" {
                show_window(app); // 일하는 세션이 있으면 창에서 먼저 묻는다
                let _ = app.emit("quit-requested", ());
            }
        })
        // 창을 닫아도 메뉴 막대에 남아서 세션이 계속 돈다. 완전히 끄는 건 종료(⌘Q)뿐이다.
        .setup(|app| {
            install_assets();
            remote::attach(app.handle().clone());
            let open = MenuItem::with_id(app, "tray-open", say("Julgi 열기", "Open Julgi"), true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "tray-quit", say("종료", "Quit"), true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &PredefinedMenuItem::separator(app)?, &quit])?;
            let mut tray = TrayIconBuilder::with_id("main").menu(&menu).tooltip("Julgi").on_menu_event(|app, event| {
                show_window(app);
                if event.id() == "tray-quit" {
                    let _ = app.emit("quit-requested", ());
                }
            });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;
            // 어디서든 Julgi 창을 불러내고 다시 넣는 키. config.json의 hotkey로 바꾼다 (기본 ⌃⌘J)
            {
                use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
                let wanted = std::fs::read_to_string(data_dir().join("config.json"))
                    .ok()
                    .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok())
                    .and_then(|v| v.get("hotkey").and_then(|h| h.as_str()).map(str::to_owned))
                    .unwrap_or_else(|| "ctrl+super+KeyJ".into());
                app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(|app, _shortcut, event| {
                            if event.state() != ShortcutState::Pressed {
                                return;
                            }
                            // 보고 있던 창이면 넣고, 아니면 꺼내 앞으로 가져온다
                            match app.get_webview_window("main") {
                                Some(window) if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) => {
                                    let _ = window.hide();
                                }
                                _ => show_window(app),
                            }
                        })
                        .build(),
                )?;
                // 키 이름이 틀렸거나 다른 앱이 쓰고 있어도 Julgi는 뜨게 한다
                if !wanted.is_empty() {
                    if let Ok(shortcut) = wanted.parse::<Shortcut>() {
                        let _ = app.global_shortcut().register(shortcut);
                    }
                }
            }
            watch_waiting(app.handle().clone());
            Ok(())
        })
        .manage(Ptys::default())
        .invoke_handler(tauri::generate_handler![lang::set_lang, pty_spawn, pty_write, pty_resize, pty_kill, clipboard_paste, dictate, term_states, log_line, env_flag, env_value, home_dir, layout_load, layout_save, handoff_write, config_load, sessions_elsewhere,
            session_kill_elsewhere, app_exit, held_sessions, hold_keep, hold_rename, app_restart, sql_ledgers, data_read, data_write, data_append, data_remove, brain_load, notify, notify_run, tray_count, set_hotkey, repo_peek, repo_refs, repo_sync, git_siblings, route_ask, memory_load, inbox_take, default_dir, dirs_exist, path_find, path_open_with, file_read, file_image, project_make, ledger::last_reply, ledger::reply_after, ledger::sessions_with, ledger::sessions_said, ledger::recent_replies, ledger::last_exchange, ledger::agents_running, ledger::session_moved, ledger::turn_tools, ledger::session_workdir, ledger::ledger_scan, remote::remote_start, remote::remote_stop, remote::remote_publish, remote::remote_reclaim, remote::spaces_find, usage::claude_usage, usage::codex_usage, usage::accounts, usage::claude_models, datadog::dd_connect, datadog::dd_disconnect, datadog::dd_alerts, jira::jira_connect, jira::jira_disconnect, jira::jira_me, jira::jira_search, jira::jira_mine, jira::jira_sprint, jira::jira_projects, jira::jira_statuses, jira::jira_view, jira::jira_image, ci::ci_runs, ci::ci_jobs, ci::ci_log, argo::argo_status, argo::argo_logout, argo::argo_apps, argo::argo_app, argo::argo_reach, argo::argo_trail, jira::jira_transitions, jira::jira_transition, jira::jira_comment, tokens::token_usage, github::gh_status, github::glab_status, github::pr_view, github::pr_diff, github::pr_comments, github::repo_slug, github::pr_status, github::pr_review_requests, github::pr_mine, github::pr_list, github::pr_comment, github::pr_line_comment, github::pr_reply, github::pr_review, github::pr_merge, github::pr_close, github::pr_reopen, term_load, habits::habits, habits::corrections, skills::skill_usage, skills::skills_list, skills::skill_apply, skills::skill_retire, work::worktree_add, work::worktree_drop, work::repo_changes, work::repo_stat, work::repo_has, work::repo_snapshot, work::repo_undo, work::dir_tree, work::file_write, work::file_create, work::file_move, work::file_trash, work::ssh_hosts, work::repo_diff, work::repo_moved, work::repo_key, work::repo_state, work::repo_mrs, work::repo_commits, work::repo_act, work::repo_grep, work::commit_message])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            // 독 아이콘을 누르면 닫아 둔 창이 다시 나온다
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_window(app);
            }
            let _ = (app, &event);
        });
}

#[cfg(test)]
mod resume_tests {
    use super::resumed_id;

    #[test]
    #[cfg(target_os = "macos")]
    fn footprint_counts_memory_this_process_touched() {
        use super::footprint_kb;
        let before = footprint_kb(std::process::id()).unwrap();
        let held = std::hint::black_box(vec![1u8; 64 << 20]);
        let after = footprint_kb(std::process::id()).unwrap();
        assert!(after >= before + 50_000, "{before} -> {after}");
        drop(held);
        assert_eq!(footprint_kb(u32::MAX >> 1), None);
    }

    #[test]
    fn finds_the_resumed_session_but_not_a_fork() {
        let id = "de9fef75-89e2-4464-b9e7-01e0dbf80392";
        assert_eq!(resumed_id(&format!("JULGI_SESSION={id} claude --resume {id} --settings '{{}}'")), Some(id));
        assert_eq!(resumed_id(&format!("claude --session-id 11111111-2222-3333-4444-555555555555 --resume {id} --fork-session")), None);
        assert_eq!(resumed_id("claude --session-id 11111111-2222-3333-4444-555555555555"), None);
    }
}

#[cfg(test)]
mod notify_tests {
    /// 제목과 내용은 환경 변수로만 넘어가고, 그 안의 셸 글자는 명령으로 읽히지 않는다
    #[test]
    fn the_notify_command_gets_title_and_body_as_data() {
        let dir = std::env::temp_dir().join(format!("julgi-notify-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (out, trap) = (dir.join("out"), dir.join("trap"));
        super::notify_run(format!("printf '%s|%s' \"$JULGI_TITLE\" \"$JULGI_BODY\" > '{}'", out.display()), format!("a\"; touch '{}'; \"", trap.display()), "$(id) `id`".into());
        assert_eq!(std::fs::read_to_string(&out).unwrap(), format!("a\"; touch '{}'; \"|$(id) `id`", trap.display()));
        assert!(!trap.exists());
        let _ = std::fs::remove_file(&out);
        let _ = std::fs::remove_dir(&dir);
    }
}
