//! 장부: Claude Code 대화 기록을 훑어 세션 목록을 만든다.
//! 결과는 ~/.julgi/ledger.json에 두고, 크기와 수정 시각이 그대로인 파일은 다시 읽지 않는다.
//! 장부는 지워도 된다. 대화 기록에서 다시 만들어진다.

use std::{
    collections::HashMap,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;

const TAIL_BYTES: u64 = 600_000;
const HEAD_BYTES: u64 = 200_000;
/// 작업 목록을 알려 주는 바깥 명령은 이보다 자주 돌리지 않는다
const WORKS_EVERY: Duration = Duration::from_secs(300);

#[derive(Serialize, Deserialize, Clone, Default)]
pub struct SessionInfo {
    pub id: String,
    pub cwd: String,
    pub branch: String,
    pub title: String,
    /// 자리를 비운 사이 Claude Code가 남긴 요약
    pub recap: String,
    /// 마지막 턴에 실린 컨텍스트 크기(토큰)
    pub tokens: u64,
    /// 마지막 답을 쓴 모델 id (claude-opus-5-5 같은). /model로 바꾸면 다음 답부터 바뀐다
    #[serde(default)]
    pub model: String,
    /// 대화에 나온 산출물 링크 (아티팩트, PR·MR, 티켓). 최근 것이 뒤에 온다
    #[serde(default)]
    pub links: Vec<String>,
    /// 세션이 새로 만든 파일(Write 도구로 통째로 쓴 것)의 경로. 최근 것이 뒤에 온다. 임시 폴더의 것은 뺀다
    #[serde(default)]
    pub files: Vec<String>,
    /// 이 세션이 올린 아티팩트의 주소 → 이름(페이지 제목, 없으면 올릴 때 적은 설명). 링크를 "아티팩트 55EgFd" 대신 이름으로 보여 주는 데 쓴다
    #[serde(default)]
    pub link_names: std::collections::HashMap<String, String>,
    /// 이름을 찾으려고 파일 전체를 한 번 읽었는가. 평소에는 끝부분만 읽으므로, 오래전에 올린 아티팩트는 이때 한 번만 찾는다
    #[serde(default)]
    pub named_whole: bool,
    pub mtime: u64,
    /// 사람이 마지막으로 말한 때(유닉스 초). 목록은 이 순서다. Claude Code가 덧붙이는 요약 같은 쓰기로는 줄이 옮겨 다니지 않게.
    /// 파일 끝에 사람 말이 없으면 전에 찾은 값을 넘겨받고, 그것도 없으면 0(그때는 mtime으로 센다)
    #[serde(default)]
    pub said_at: u64,
    /// 대화가 두 갈래로 갈라져 둘 다 이어 쓰였다: 두 곳에서 같은 세션을 이어 열어 각자 자기 갈래만 아는 상태
    #[serde(default)]
    pub split: bool,
    pub size: u64,
    /// 폴더가 속한 git 레포 이름. 훑을 때마다 다시 채운다
    #[serde(default)]
    pub repo: String,
    /// 레포의 origin이 GitHub이면 그 소유자(사용자나 조직). 목록의 레포 머리에 그 프로필 사진을 단다. 아니면 비어 있다
    #[serde(default)]
    pub owner: String,
    /// Claude Code가 적어 둔 세션을 연 길(entrypoint). 터미널에서 열면 "cli", 스크립트나 SDK가 돌리면 "sdk-cli" 같은 값.
    /// 가장 최근 줄의 값이다. 스크립트가 시작한 세션을 사람이 이어받으면 "cli"로 바뀐다
    #[serde(default)]
    pub entry: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(default)]
pub struct Work {
    pub key: String,
    pub title: String,
    pub repo: String,
    pub branches: Vec<String>,
}

#[derive(Serialize)]
pub struct Ledger {
    pub sessions: Vec<SessionInfo>,
    pub works: Vec<Work>,
}

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()))
}

fn read_range(path: &Path, from: u64, len: u64) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut buf = Vec::new();
    file.take(len).read_to_end(&mut buf).ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

const LINK_MARKS: [&str; 5] = ["claude.ai/artifact/", "/pull/", "/merge_requests/", "atlassian.net/browse/", "/issues/"];
const MAX_LINKS: usize = 12;

/// 글에서 산출물로 볼 만한 링크만 뽑는다. 순서를 지키고 중복은 뒤쪽 것을 남긴다.
fn collect_links(text: &str, links: &mut Vec<String>) {
    let mut rest = text;
    while let Some(at) = rest.find("https://") {
        let tail = &rest[at..];
        let end = tail
            .find(|c: char| c.is_whitespace() || "\"\\<>()[]{}'`|,".contains(c) || !c.is_ascii())
            .unwrap_or(tail.len());
        let url = tail[..end].trim_end_matches(['.', ':', ';', '!', '?']);
        // 표시 뒤에 번호나 키가 실제로 붙어 있어야 한다. "…/browse/<키>"처럼 자리만 잡아 둔 예시 주소는 링크가 아니다
        let real = |mark: &&str| url.find(*mark).is_some_and(|i| url[i + mark.len()..].chars().next().is_some_and(|c| c.is_ascii_alphanumeric()));
        if LINK_MARKS.iter().any(|mark| real(&mark)) {
            links.retain(|known| known != url);
            links.push(url.to_owned());
        }
        rest = &tail[end.max(8)..];
    }
}

/// Claude가 Write 도구로 쓴 파일을 모은다. 고치기(Edit)는 코드 변경이라 검토 화면이 보여 주고, 여기는 새로 만든 것만 둔다.
fn collect_files(v: &Value, files: &mut Vec<String>) {
    for part in v["message"]["content"].as_array().into_iter().flatten() {
        if part["type"] != "tool_use" || part["name"] != "Write" {
            continue;
        }
        let Some(path) = part["input"]["file_path"].as_str() else { continue };
        if ["/tmp/", "/private/tmp/", "/var/folders/", "/private/var/"].iter().any(|t| path.starts_with(t)) {
            continue;
        }
        files.retain(|known| known != path);
        files.push(path.to_owned());
    }
    if files.len() > MAX_LINKS {
        files.drain(..files.len() - MAX_LINKS);
    }
}

/// 아티팩트를 올리는 도구 호출에서 그 페이지의 이름을 얻는다: 적어 준 제목, 없으면 HTML 파일의 <title>, 그것도 없으면 설명.
fn artifact_name(input: &Value) -> Option<String> {
    let from_file = || {
        let head = read_range(Path::new(input["file_path"].as_str()?), 0, 65_536)?;
        let at = head.find("<title>")? + 7;
        Some(head[at..at + head[at..].find("</title>")?].trim().to_owned())
    };
    let name = input["title"].as_str().map(str::to_owned).filter(|t| !t.is_empty()).or_else(from_file).filter(|t| !t.is_empty()).or_else(|| input["description"].as_str().map(str::to_owned))?;
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    (!name.is_empty()).then(|| name.chars().take(60).collect())
}

/// 한 줄에서 아티팩트 올리기와 그 결과를 짝지어, 결과에 적힌 주소에 이름을 붙인다. pending: 도구 호출 id → 이름
fn collect_names(v: &Value, pending: &mut std::collections::HashMap<String, String>, names: &mut std::collections::HashMap<String, String>) {
    for part in v["message"]["content"].as_array().into_iter().flatten() {
        if part["type"] == "tool_use" && part["name"] == "Artifact" && part["input"]["file_path"].is_string() {
            if let (Some(id), Some(name)) = (part["id"].as_str(), artifact_name(&part["input"])) {
                pending.insert(id.to_owned(), name);
            }
        } else if part["type"] == "tool_result" {
            let Some(name) = part["tool_use_id"].as_str().and_then(|id| pending.remove(id)) else { continue };
            let text = part["content"].to_string();
            let mut found = Vec::new();
            collect_links(&text, &mut found);
            // 결과 글의 맨 앞에 "Published … at <주소>"가 온다. 뒤쪽 안내 글에 다른 주소가 섞여 있어도 첫 아티팩트 주소만 쓴다
            if let Some(url) = found.iter().find(|u| u.contains("claude.ai/artifact/")) {
                names.insert(url.clone(), name);
            }
        }
    }
}

/// 글 속의 마크다운 링크 "[이름](아티팩트 주소)"에서도 이름을 얻는다(티켓 본문이나 다른 세션의 답에 적힌 것). 올릴 때 얻은 이름이 있으면 그것이 먼저다.
fn collect_md_names(text: &str, names: &mut std::collections::HashMap<String, String>) {
    let mark = "](https://claude.ai/artifact/";
    let mut rest = text;
    while let Some(at) = rest.find(mark) {
        let label = rest[..at].rfind('[').map(|open| rest[open + 1..at].trim());
        let mut found = Vec::new();
        // 글자 단위로 자른다. 바이트 수로 자르면 한글 글자 가운데가 걸려 죽는다
        collect_links(&rest[at + 2..].chars().take(200).take_while(|c| *c != ')').collect::<String>(), &mut found);
        if let (Some(label), Some(url)) = (label, found.first()) {
            // 이름 자리에 주소를 그대로 적었거나 줄이 넘어간 것은 이름이 아니다
            if !label.is_empty() && label.chars().count() <= 80 && !label.contains("http") && !label.contains("\\n") {
                names.entry(url.clone()).or_insert_with(|| label.chars().take(60).collect());
            }
        }
        rest = &rest[at + mark.len()..];
    }
}

/// 이름 없는 아티팩트 링크가 남아 있으면 대화 기록 전체를 한 번 훑어 이름을 찾는다. 올린 기록이 끝부분 밖으로 밀려난 긴 세션을 위한 것이다.
/// 세션마다 한 번만 한다. 그 뒤에 올린 것은 끝부분을 읽을 때 잡히고, 찾아 둔 이름은 다음 훑기로 넘겨받는다. 돌려주는 값: 무언가 바뀌었는가
fn name_whole(path: &Path, info: &mut SessionInfo) -> bool {
    if info.named_whole || info.links.iter().all(|u| !u.contains("claude.ai/artifact/") || info.link_names.contains_key(u)) {
        return false;
    }
    info.named_whole = true;
    let Ok(file) = fs::File::open(path) else { return true };
    let mut pending = std::collections::HashMap::new();
    for line in std::io::BufRead::lines(std::io::BufReader::new(file)).map_while(Result::ok) {
        // 줄마다 JSON으로 풀면 느리다. 아티팩트 이야기가 든 줄만 푼다
        if !line.contains("\"Artifact\"") && !line.contains("claude.ai/artifact/") {
            continue;
        }
        if let Ok(v) = serde_json::from_str::<Value>(&line) {
            collect_names(&v, &mut pending, &mut info.link_names);
        }
    }
    // 올릴 때의 이름을 다 모은 뒤에, 남은 것만 글 속 링크의 이름으로 채운다
    if let Ok(file) = fs::File::open(path) {
        for line in std::io::BufRead::lines(std::io::BufReader::new(file)).map_while(Result::ok) {
            if line.contains("](https://claude.ai/artifact/") {
                collect_md_names(&line, &mut info.link_names);
            }
        }
    }
    true
}

fn first_text(message: &Value) -> Option<String> {
    let content = &message["content"];
    let text = match content {
        Value::String(s) => s.clone(),
        Value::Array(parts) => parts.iter().find_map(|p| p["text"].as_str().map(str::to_owned))?,
        _ => return None,
    };
    let text = text.trim();
    if text.is_empty() || text.starts_with('<') {
        return None;
    }
    // 제목으로 쓸 것이라 첨부 표시와 링크는 뺀다
    let line: String = text
        .lines()
        .next()
        .unwrap_or("")
        .split_whitespace()
        .filter(|word| !word.starts_with("http") && !word.starts_with("[Image") && !(word.starts_with('#') && word.ends_with(']')))
        .collect::<Vec<_>>()
        .join(" ");
    if line.is_empty() {
        return None;
    }
    Some(line.chars().take(60).collect())
}

/// "2026-12-03T04:43:26.123Z" → 유닉스 초. UTC만 온다
fn iso_secs(s: &str) -> Option<u64> {
    let n = |r: std::ops::Range<usize>| s.get(r)?.parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let days = 365 * y + y / 4 - y / 100 + y / 400 + (153 * m + 2) / 5 + d - 719_469;
    u64::try_from(days * 86_400 + n(11..13)? * 3600 + n(14..16)? * 60 + n(17..19)?).ok()
}

/// 같은 메시지 아래 두 갈래가 각각 3개 넘게 이어졌고 쓰인 시간대가 겹치는가.
/// 되감기(esc esc)로 갈라진 것은 옛 갈래가 먼저 끝나 겹치지 않고, 함께 부른 도구의 결과는 갈래가 하나짜리라 걸리지 않는다
fn split_live(tree: &[(String, String, u64)]) -> bool {
    use std::collections::HashMap;
    let at: HashMap<&str, u64> = tree.iter().map(|(u, _, t)| (u.as_str(), *t)).collect();
    let mut kids: HashMap<&str, Vec<&str>> = HashMap::new();
    for (u, p, _) in tree {
        if !p.is_empty() {
            kids.entry(p.as_str()).or_default().push(u.as_str());
        }
    }
    let span = |root: &str| {
        let (mut n, mut lo, mut hi, mut stack) = (0, u64::MAX, 0, vec![root]);
        while let Some(x) = stack.pop() {
            n += 1;
            let t = at.get(x).copied().unwrap_or(0);
            lo = lo.min(t);
            hi = hi.max(t);
            stack.extend(kids.get(x).into_iter().flatten().copied());
        }
        (n, lo, hi)
    };
    kids.values().filter(|c| c.len() > 1).any(|c| {
        let big: Vec<_> = c.iter().map(|k| span(k)).filter(|s| s.0 >= 3).collect();
        big.iter().enumerate().any(|(i, a)| big[i + 1..].iter().any(|b| a.2 > b.1 && b.2 > a.1))
    })
}

/// 목록의 순서: 사람이 마지막으로 말한 때, 모르면 파일이 바뀐 때
pub fn order_key(s: &SessionInfo) -> u64 {
    if s.said_at > 0 { s.said_at } else { s.mtime }
}

fn scan_file(path: &Path, mtime: u64, size: u64) -> Option<SessionInfo> {
    let mut info = SessionInfo {
        id: path.file_stem()?.to_string_lossy().into_owned(),
        mtime,
        size,
        ..Default::default()
    };

    // 제목, 요약, 크기는 턴마다 다시 적히므로 파일 끝만 읽어도 최신 값이 나온다.
    let from = size.saturating_sub(TAIL_BYTES);
    let tail = read_range(path, from, TAIL_BYTES)?;
    let mut lines = tail.lines();
    if from > 0 {
        lines.next(); // 중간에서 잘린 첫 줄
    }
    let mut pending = std::collections::HashMap::new();
    let mut tree: Vec<(String, String, u64)> = Vec::new();
    for line in lines {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if matches!(v["type"].as_str(), Some("user" | "assistant")) && v["isSidechain"] != true {
            if let Some(uuid) = v["uuid"].as_str() {
                let at = v["timestamp"].as_str().and_then(iso_secs).unwrap_or(0);
                tree.push((uuid.to_owned(), v["parentUuid"].as_str().unwrap_or("").to_owned(), at));
            }
        }
        collect_names(&v, &mut pending, &mut info.link_names);
        // 링크는 사람과 Claude가 주고받은 말에서만 모은다 (도구 설정 같은 기록은 뺀다)
        if matches!(v["type"].as_str(), Some("user" | "assistant")) && v["isSidechain"] != true {
            collect_links(line, &mut info.links);
            collect_files(&v, &mut info.files);
        }
        if let Some(cwd) = v["cwd"].as_str() {
            info.cwd = cwd.to_owned();
            if let Some(branch) = v["gitBranch"].as_str() {
                info.branch = branch.to_owned();
            }
        }
        if let Some(entry) = v["entrypoint"].as_str() {
            info.entry = entry.to_owned();
        }
        match v["type"].as_str() {
            Some("ai-title") => {
                if let Some(t) = v["aiTitle"].as_str() {
                    info.title = t.to_owned();
                }
            }
            Some("custom-title") => {
                if let Some(t) = v["customTitle"].as_str() {
                    info.title = t.to_owned();
                }
            }
            Some("system") if v["subtype"] == "away_summary" => {
                if let Some(t) = v["content"].as_str() {
                    info.recap = t.to_owned();
                }
            }
            Some("user") if v["isSidechain"] != true && v["isMeta"] != true && first_text(&v["message"]).is_some() => {
                if let Some(at) = v["timestamp"].as_str().and_then(iso_secs) {
                    info.said_at = at;
                }
            }
            Some("assistant") if v["isSidechain"] != true => {
                let usage = &v["message"]["usage"];
                let sum: u64 = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]
                    .iter()
                    .filter_map(|k| usage[*k].as_u64())
                    .sum();
                if sum > 0 {
                    info.tokens = sum;
                }
                // 오류 안내 같은 Claude Code가 지어낸 답은 "<synthetic>"이다
                if let Some(m) = v["message"]["model"].as_str().filter(|m| m.starts_with("claude")) {
                    info.model = m.to_owned();
                }
            }
            _ => {}
        }
    }

    info.split = split_live(&tree);

    if info.title.is_empty() || info.cwd.is_empty() {
        let head = read_range(path, 0, HEAD_BYTES)?;
        for line in head.lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
            if info.cwd.is_empty() {
                if let Some(cwd) = v["cwd"].as_str() {
                    info.cwd = cwd.to_owned();
                    info.branch = v["gitBranch"].as_str().unwrap_or("").to_owned();
                }
            }
            if info.title.is_empty() && v["type"] == "user" && v["isSidechain"] != true {
                if let Some(text) = first_text(&v["message"]) {
                    info.title = text;
                }
            }
            if !info.title.is_empty() && !info.cwd.is_empty() {
                break;
            }
        }
    }

    if info.links.len() > MAX_LINKS {
        info.links.drain(..info.links.len() - MAX_LINKS);
    }

    // 대화가 한 번도 없었던 파일은 세션으로 치지 않는다
    if info.cwd.is_empty() || info.title.is_empty() {
        return None;
    }
    Some(info)
}

fn scan_sessions() -> Vec<SessionInfo> {
    let cache_path = home().join(".julgi/ledger-v7.json");
    let cache: HashMap<String, Option<SessionInfo>> = fs::read_to_string(&cache_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    let mut next: HashMap<String, Option<SessionInfo>> = HashMap::new();
    let mut changed = false;

    let projects = home().join(".claude/projects");
    for project in fs::read_dir(projects).into_iter().flatten().flatten() {
        for entry in fs::read_dir(project.path()).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            let key = path.to_string_lossy().into_owned();
            let cached = cache.get(&key).filter(|hit| match hit {
                Some(info) => info.mtime == mtime && info.size == meta.len(),
                None => false, // 세션이 아니라고 봤던 파일은 싸니까 다시 본다
            });
            let mut info = match cached {
                Some(hit) => hit.clone(),
                None => {
                    changed = true;
                    let mut fresh = scan_file(&path, mtime, meta.len());
                    // 전에 찾아 둔 아티팩트 이름은 넘겨받는다. 올린 기록이 끝부분 밖으로 밀려나도 이름이 남는다
                    if let (Some(now), Some(Some(old))) = (fresh.as_mut(), cache.get(&key)) {
                        for (url, name) in &old.link_names {
                            now.link_names.entry(url.clone()).or_insert_with(|| name.clone());
                        }
                        now.named_whole = old.named_whole;
                        if now.said_at == 0 {
                            now.said_at = old.said_at;
                        }
                    }
                    fresh
                }
            };
            if let Some(now) = info.as_mut() {
                changed |= name_whole(&path, now);
            }
            next.insert(key, info);
        }
    }

    if changed || next.len() != cache.len() {
        let _ = fs::create_dir_all(home().join(".julgi"));
        if let Ok(json) = serde_json::to_string(&next) {
            let _ = fs::write(&cache_path, json);
        }
    }
    let mut sessions: Vec<SessionInfo> = next.into_values().flatten().collect();
    sessions.sort_by(|a, b| order_key(b).cmp(&order_key(a)));
    sessions
}

/// 세션의 폴더가 속한 git 레포의 이름과 GitHub 소유자. 하위 폴더에서 열었어도, 워크트리에서 열었어도 원래 레포의 것이 나온다.
/// 폴더가 이미 없거나 git 레포가 아니면 빈 문자열이고, 그때는 화면 쪽이 폴더 이름으로 대신한다.
fn repo_name(cwd: &str) -> (String, String) {
    let mut dir = Path::new(cwd);
    loop {
        let git = dir.join(".git");
        if git.is_dir() {
            return (name_of(dir), owner_of(&git));
        }
        if git.is_file() {
            // 워크트리의 .git은 "gitdir: <원래 레포>/.git/worktrees/<이름>" 한 줄짜리 파일이다
            let pointer = fs::read_to_string(&git).unwrap_or_default();
            let target = Path::new(pointer.trim().trim_start_matches("gitdir:").trim());
            let main = target.ancestors().find(|p| p.file_name().is_some_and(|n| n == ".git")).and_then(Path::parent);
            let main = main.unwrap_or(dir);
            return (name_of(main), owner_of(&main.join(".git")));
        }
        match dir.parent() {
            Some(parent) => dir = parent,
            None => return (String::new(), String::new()),
        }
    }
}

/// .git/config에서 origin의 주소를 읽어 GitHub 소유자를 꺼낸다. 훑을 때마다 부르므로 git을 띄우지 않고 파일만 읽는다
fn owner_of(git_dir: &Path) -> String {
    origin_url(&fs::read_to_string(git_dir.join("config")).unwrap_or_default())
        .and_then(crate::github::slug_of)
        .and_then(|slug| slug.split_once('/').map(|(owner, _)| owner.to_owned()))
        .unwrap_or_default()
}

fn origin_url(config: &str) -> Option<&str> {
    let mut in_origin = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_origin = line == r#"[remote "origin"]"#;
        } else if in_origin {
            if let Some((key, value)) = line.split_once('=') {
                if key.trim() == "url" {
                    return Some(value.trim());
                }
            }
        }
    }
    None
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// 바깥 도구가 알려 주는 "작업" 목록. Julgi는 작업이 어디서 오는지 모른다.
/// 설정의 worksCommand가 있으면 그 명령의 출력을, 없으면 ~/.julgi/works.json을 읽는다.
/// 형식: [{"key": "PROJ-123", "title": "…", "repo": "…", "branches": ["feature/…"]}]
fn load_works(command: Option<String>) -> Vec<Work> {
    static CACHE: Mutex<Option<(Instant, String, Vec<Work>)>> = Mutex::new(None);
    let Some(command) = command.filter(|c| !c.trim().is_empty()) else {
        return fs::read_to_string(home().join(".julgi/works.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    };
    let mut cache = CACHE.lock().unwrap();
    if let Some((at, asked, works)) = cache.as_ref() {
        if *asked == command && at.elapsed() < WORKS_EVERY {
            return works.clone();
        }
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let works: Vec<Work> = std::process::Command::new(shell)
        .args(["-l", "-c", &command])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()
        .and_then(|out| serde_json::from_slice(&out.stdout).ok())
        .unwrap_or_default();
    *cache = Some((Instant::now(), command, works.clone()));
    works
}

/// 세션의 마지막 Claude 답변 글. 갈아탈 때 인계 요약을 꺼내는 데 쓴다.
#[tauri::command(async)]
pub fn last_reply(session_id: String) -> Option<String> {
    replies_of(&session_id)?.pop()
}

/// 대화 기록 전체에서 이 글(링크, 아티팩트 주소 같은 것)이 나온 세션 ID들, 최근에 쓴 것부터 20개.
/// 세션이 기억하는 링크는 마지막 몇 개뿐이라, 오래전에 한 번 나온 아티팩트 링크로는 그것만으로 못 찾는다. 그래서 기록을 직접 훑는다.
#[tauri::command(async)]
pub fn sessions_with(text: String) -> Vec<String> {
    transcripts_with(&home().join(".claude/projects"), text.trim().as_bytes(), None, u64::MAX, &|| true)
}

/// 찾기 상자에 친 말이 대화 안에서 오간 세션 ID들, 최근에 쓴 것부터 20개. 글자를 칠 때마다 불리므로 가볍게 한다:
/// 최근 60일 안에 쓴 기록만 보고, 그사이 새로 찾기 시작했으면 그만둔다.
/// ponytail: 기록 파일의 글자 그대로 맞춰 본다(영어 대소문자만 안 가린다). 따옴표나 줄바꿈이 낀 말은 기록에 다르게 적혀 있어 놓친다. 색인은 없다. 기록이 훨씬 커져 느려지면 그때 색인을 둔다
#[tauri::command(async)]
pub fn sessions_said(text: String) -> Vec<String> {
    static LATEST: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let mine = LATEST.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    let since = std::time::SystemTime::now() - std::time::Duration::from_secs(60 * 86400);
    transcripts_with(&home().join(".claude/projects"), text.trim().as_bytes(), Some(since), u64::MAX, &|| LATEST.load(std::sync::atomic::Ordering::SeqCst) == mine)
}

/// 파일에 needle이 들었는가. 통째로 읽지 않고 조각으로 훑다가 찾으면 바로 멈춘다(큰 기록은 수백 MB다).
/// 조각 경계에 걸친 것을 놓치지 않게 앞 조각의 끝을 needle 길이만큼 이어 붙인다
fn file_has(path: &Path, finder: &memchr::memmem::Finder, len: usize) -> bool {
    let Ok(mut file) = fs::File::open(path) else { return false };
    let mut buf = vec![0u8; (1 << 20) + len];
    let mut kept = 0;
    loop {
        let Ok(n) = file.read(&mut buf[kept..]) else { return false };
        if n == 0 {
            return false;
        }
        let end = kept + n;
        // 영어 대소문자를 가리지 않는다. 찾는 말도 소문자로 바꿔 두었다
        buf[kept..end].make_ascii_lowercase();
        if finder.find(&buf[..end]).is_some() {
            return true;
        }
        kept = end.min(len.saturating_sub(1));
        buf.copy_within(end - kept..end, 0);
    }
}

/// root 아래 대화 기록(*/*.jsonl) 가운데 needle이 든 것의 세션 ID, 최근에 쓴 것부터 20개.
/// since보다 오래된 기록은 건너뛰고, 훑은 파일 크기의 합이 budget을 넘거나 go가 false가 되면 거기서 멈춘다.
/// 최근 것부터 차례로 집어 여러 가닥이 나눠 읽는다
fn transcripts_with(root: &Path, needle: &[u8], since: Option<std::time::SystemTime>, budget: u64, go: &(dyn Fn() -> bool + Sync)) -> Vec<String> {
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
    if needle.len() < 6 {
        return Vec::new();
    }
    let needle = needle.to_ascii_lowercase();
    let finder = memchr::memmem::Finder::new(&needle);
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|project| fs::read_dir(project.path()).ok())
        .flatten()
        .flatten()
        .filter(|f| f.path().extension().is_some_and(|e| e == "jsonl"))
        .filter_map(|f| {
            let meta = f.metadata().ok()?;
            let at = meta.modified().ok()?;
            since.is_none_or(|since| at >= since).then(|| (at, meta.len(), f.path()))
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    let (next, read, found) = (AtomicUsize::new(0), AtomicU64::new(0), AtomicUsize::new(0));
    let hits: std::sync::Mutex<Vec<usize>> = std::sync::Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                // 앞에서부터 차례로 집으므로, 집힌 것은 모두 끝까지 본다. 그래서 앞의 20개가 정확하다
                if found.load(Ordering::SeqCst) >= 20 || read.load(Ordering::SeqCst) >= budget || !go() {
                    break;
                }
                let at = next.fetch_add(1, Ordering::SeqCst);
                let Some((_, size, path)) = files.get(at) else { break };
                read.fetch_add(*size, Ordering::SeqCst);
                if file_has(path, &finder, needle.len()) {
                    found.fetch_add(1, Ordering::SeqCst);
                    hits.lock().unwrap().push(at);
                }
            });
        }
    });
    let mut hits = hits.into_inner().unwrap();
    hits.sort_unstable();
    hits.into_iter().take(20).filter_map(|at| files[at].2.file_stem().map(|id| id.to_string_lossy().into_owned())).collect()
}

/// since(초) 뒤에 적힌 마지막 Claude 답. 그 뒤로 답이 없으면 None.
/// 갈아타기 도중 Julgi가 다시 켜졌을 때, 인계 부탁에 대한 답이 그새 대화 기록에 남았는지 보는 데 쓴다.
#[tauri::command(async)]
pub fn reply_after(session_id: String, since: u64) -> Option<String> {
    let projects = home().join(".claude/projects");
    let path = fs::read_dir(projects).ok()?.flatten().map(|project| project.path().join(format!("{session_id}.jsonl"))).find(|path| path.is_file())?;
    let size = fs::metadata(&path).ok()?.len();
    let tail = read_range(&path, size.saturating_sub(TAIL_BYTES), TAIL_BYTES)?;
    tail.lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|v| v["type"] == "assistant" && v["isSidechain"] != true)
        .filter(|v| v["timestamp"].as_str().and_then(iso_secs).is_some_and(|at| at >= since))
        .filter_map(|v| {
            let text: Vec<String> = v["message"]["content"].as_array().into_iter().flatten().filter_map(|part| part["text"].as_str().map(str::to_owned)).collect();
            (!text.is_empty()).then(|| text.join("\n"))
        })
        .last()
}

/// 세션의 최근 Claude 답변 글들, 최근 것이 앞. 코드 블록을 복사하는 데 쓴다.
#[tauri::command(async)]
pub fn recent_replies(session_id: String) -> Vec<String> {
    let mut all = replies_of(&session_id).unwrap_or_default();
    all.reverse();
    all.truncate(8);
    all
}

fn replies_of(session_id: &str) -> Option<Vec<String>> {
    let projects = home().join(".claude/projects");
    let path = fs::read_dir(projects)
        .ok()?
        .flatten()
        .map(|project| project.path().join(format!("{session_id}.jsonl")))
        .find(|path| path.is_file())?;
    let size = fs::metadata(&path).ok()?.len();
    let tail = read_range(&path, size.saturating_sub(TAIL_BYTES), TAIL_BYTES)?;
    let mut replies = Vec::new();
    for line in tail.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v["type"] != "assistant" || v["isSidechain"] == true {
            continue;
        }
        let text: Vec<&str> = v["message"]["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|part| part["text"].as_str())
            .collect();
        if !text.is_empty() {
            replies.push(text.join("\n"));
        }
    }
    Some(replies)
}

/// 기록 한 줄이 내가 한 말이면 그 글. 도구 결과나 시스템이 끼워 넣은 글은 None.
/// 붙여넣기로 시작한 말은 "<pasted_content"로 시작해서 시스템 글과 비슷해 보인다. 누가 한 말인지 적혀 있으면 그것을 믿는다
fn my_words(v: &Value) -> Option<String> {
    if v["type"] != "user" || v["isSidechain"] == true || v["isMeta"] == true || v["isCompactSummary"] == true {
        return None;
    }
    let content = &v["message"]["content"];
    let text = match content.as_str() {
        Some(text) => text.to_string(),
        None => content.as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n"),
    };
    let text = text.trim();
    let mine = match v["origin"]["kind"].as_str() {
        Some(kind) => kind == "human",
        None => !text.starts_with('<') || text.starts_with("<pasted_content"),
    };
    (mine && !text.is_empty()).then(|| text.lines().filter(|line| !line.trim_start().starts_with("<pasted_content") && line.trim() != "</pasted_content>").collect::<Vec<_>>().join("\n").trim().to_string())
}

/// 지난 차례 하나: 내가 한 말과 그 차례의 마지막 답. at은 답이 적힌 때(초)
#[derive(Serialize, Clone)]
pub struct Exchange {
    pub said: String,
    pub text: String,
    pub at: u64,
}

fn exchanges_of(tail: &str) -> Vec<Exchange> {
    let mut out: Vec<Exchange> = Vec::new();
    for line in tail.lines() {
        // 도구 결과 같은 긴 줄을 다 풀어 읽지 않게 종류부터 본다
        if !line.contains("\"type\":\"user\"") && !line.contains("\"type\":\"assistant\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if let Some(said) = my_words(&v) {
            out.push(Exchange { said: said.chars().take(400).collect(), text: String::new(), at: v["timestamp"].as_str().and_then(iso_secs).unwrap_or(0) });
        } else if v["type"] == "assistant" && v["isSidechain"] != true {
            let text = v["message"]["content"].as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n");
            if let Some(last) = out.last_mut().filter(|_| !text.trim().is_empty()) {
                last.text = text.trim().chars().take(12_000).collect();
                last.at = v["timestamp"].as_str().and_then(iso_secs).unwrap_or(last.at);
            }
        }
    }
    out
}

/// 세션의 지난 차례들, 오래된 것이 앞. 맨 뒤는 지금 차례라 답이 비어 있을 수 있다.
/// 기록은 수백 MB까지 커진다. 끝에서부터 읽고 want개가 안 되면 더 앞까지 넓히되 most 바이트를 넘기지 않는다
pub fn exchanges(session_id: &str, want: usize, most: u64) -> Vec<Exchange> {
    let found = fs::read_dir(home().join(".claude/projects")).ok().and_then(|dirs| dirs.flatten().map(|project| project.path().join(format!("{session_id}.jsonl"))).find(|path| path.is_file()));
    let Some(path) = found else { return Vec::new() };
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    // 기록이 그대로면 전에 읽은 것을 쓴다. 잠든 세션은 거의 안 바뀌어서 폰이 다시 물어도 바로 답한다
    static SEEN: std::sync::Mutex<Option<HashMap<(String, usize, u64), (u64, Vec<Exchange>)>>> = std::sync::Mutex::new(None);
    let key = (session_id.to_owned(), want, most);
    if let Some((_, list)) = SEEN.lock().ok().and_then(|m| m.as_ref()?.get(&key).filter(|(at, _)| *at == size).cloned()) {
        return list;
    }
    let mut len = 1_500_000.min(most);
    let list = loop {
        let mut list = read_range(&path, size.saturating_sub(len), len).map(|tail| exchanges_of(&tail)).unwrap_or_default();
        if list.len() >= want || len >= size || len >= most {
            break list.split_off(list.len().saturating_sub(want));
        }
        len = (len * 4).min(most);
    };
    if let Ok(mut m) = SEEN.lock() {
        m.get_or_insert_with(HashMap::new).insert(key, (size, list.clone()));
    }
    list
}

/// 이번 차례에 세션이 한 일을 차례대로: 중간에 한 말("say")과 쓴 도구(도구 이름)와 그 대상 한 줄.
/// 내가 마지막으로 말한 뒤부터 센다. 맨 앞은 그 내 말("me")이다. 폰에서 진행 과정을 보여 주는 데 쓴다.
fn steps_of(tail: &str) -> Vec<(String, String)> {
    let short = |text: &str, max: usize| text.lines().next().unwrap_or("").chars().take(max).collect::<String>();
    let mut steps = Vec::new();
    let mut me: Option<String> = None;
    for line in tail.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v["isSidechain"] == true || v["isMeta"] == true || v["isCompactSummary"] == true {
            continue;
        }
        let content = &v["message"]["content"];
        if let Some(text) = my_words(&v) {
            steps.clear();
            me = Some(text.chars().take(400).collect());
        } else if v["type"] == "assistant" {
            for part in content.as_array().into_iter().flatten() {
                if let Some(text) = part["text"].as_str().map(str::trim).filter(|t| !t.is_empty()) {
                    steps.push(("say".to_string(), short(text, 160)));
                } else if let Some(name) = part["name"].as_str() {
                    let input = &part["input"];
                    let about = match input["file_path"].as_str() {
                        Some(path) => path.rsplit('/').next().unwrap_or(path).to_string(),
                        None => ["description", "command", "pattern", "query", "url", "skill", "title", "subject", "prompt", "action", "text"].iter().find_map(|key| input[*key].as_str()).map(|text| short(text, 100)).unwrap_or_default(),
                    };
                    steps.push((name.to_string(), about));
                }
            }
        }
    }
    // ponytail: 마지막 60개만. 더 긴 차례는 앞이 잘린다
    let mut out: Vec<(String, String)> = me.map(|text| ("me".to_string(), text)).into_iter().collect();
    out.extend(steps.split_off(steps.len().saturating_sub(60)));
    out
}

/// 이번 차례(내가 마지막으로 말한 뒤)에 세션이 부른 도구들: (이름, 입력). 도구로 바로 돌린 SQL을 장부에 줍는 데 쓴다.
fn turn_tools_of(tail: &str) -> Vec<(String, Value)> {
    let mut tools = Vec::new();
    for line in tail.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v["isSidechain"] == true || v["isMeta"] == true || v["isCompactSummary"] == true {
            continue;
        }
        let content = &v["message"]["content"];
        if v["type"] == "user" {
            let text = match content.as_str() {
                Some(text) => text.to_string(),
                None => content.as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n"),
            };
            if !text.trim().is_empty() && !text.trim_start().starts_with('<') {
                tools.clear();
            }
        } else if v["type"] == "assistant" {
            for part in content.as_array().into_iter().flatten().filter(|part| part["type"] == "tool_use") {
                tools.push((part["name"].as_str().unwrap_or("").to_string(), part["input"].clone()));
            }
        }
    }
    tools
}

#[tauri::command(async)]
pub fn turn_tools(session_id: String) -> Vec<(String, Value)> {
    let found = fs::read_dir(home().join(".claude/projects")).ok().and_then(|dirs| dirs.flatten().map(|project| project.path().join(format!("{session_id}.jsonl"))).find(|path| path.is_file()));
    let Some(path) = found else { return Vec::new() };
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    read_range(&path, size.saturating_sub(TAIL_BYTES), TAIL_BYTES).map(|tail| turn_tools_of(&tail)).unwrap_or_default()
}

/// 띄운 에이전트 가운데 아직 안 끝난 것: (toolUseId, 설명, 뒤에서 도는가). 끝나면 본 세션 기록에 그 id가 남는다.
/// 뒤에서 도는 것은 완료 알림(<tool-use-id>)으로, 앞에서 도는 것은 그 도구의 결과("tool_use_id")로 끝난 것을 안다
fn unfinished(done: &Done, launched: Vec<(String, String, bool)>) -> Vec<String> {
    launched.into_iter().filter(|(id, _, background)| !if *background { &done.noticed } else { &done.answered }.contains(id)).map(|(_, what, _)| what).collect()
}

/// 본 세션 기록에서 본 끝 표시: 완료 알림이 온 도구 id와 결과가 온 도구 id. 어디까지 읽었는지도 둔다
#[derive(Default)]
struct Done {
    read: u64,
    noticed: std::collections::HashSet<String>,
    answered: std::collections::HashSet<String>,
}

impl Done {
    fn take(&mut self, text: &str) {
        for (mark, end, into) in [("<tool-use-id>", "<", &mut self.noticed), ("\"tool_use_id\":\"", "\"", &mut self.answered)] {
            for piece in text.split(mark).skip(1) {
                if let Some(id) = piece.split(end).next().filter(|id| !id.is_empty() && id.len() < 80) {
                    into.insert(id.to_owned());
                }
            }
        }
    }
}

/// 세션마다 지금 도는 서브 에이전트의 설명. 본 세션이 답을 끝냈어도 이것이 있으면 아직 일하는 중이다
#[tauri::command(async)]
pub fn agents_running(ids: Vec<String>) -> HashMap<String, Vec<String>> {
    // 30분 넘게 아무것도 안 쓴 에이전트는 끝난 것으로 본다(앱이 꺼지며 끊긴 것 등)
    const QUIET: std::time::Duration = std::time::Duration::from_secs(30 * 60);
    let Ok(dirs) = fs::read_dir(home().join(".claude/projects")) else { return HashMap::new() };
    let dirs: Vec<PathBuf> = dirs.flatten().map(|d| d.path()).collect();
    let mut out = HashMap::new();
    for id in ids {
        let Some(dir) = dirs.iter().map(|d| d.join(&id)).find(|p| p.join("subagents").is_dir()) else { continue };
        let fresh = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age < QUIET);
        let launched: Vec<(String, String, bool)> = fs::read_dir(dir.join("subagents"))
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let stem = name.strip_suffix(".meta.json")?;
                if !fresh(&dir.join("subagents").join(format!("{stem}.jsonl"))) {
                    return None;
                }
                let meta: Value = serde_json::from_str(&fs::read_to_string(e.path()).ok()?).ok()?;
                Some((meta["toolUseId"].as_str()?.to_owned(), meta["description"].as_str().unwrap_or("").to_owned(), meta["requestShape"] == "background"))
            })
            .collect();
        if launched.is_empty() {
            continue;
        }
        // 기록이 수백 MB라 처음 한 번만 다 읽고, 그다음은 늘어난 만큼만 읽는다. 끝 표시는 몇십 MB 앞에 있을 수 있다
        static SEEN: std::sync::Mutex<Option<HashMap<PathBuf, Done>>> = std::sync::Mutex::new(None);
        let main = dir.with_extension("jsonl");
        let size = fs::metadata(&main).map(|m| m.len()).unwrap_or(0);
        let mut seen = SEEN.lock().unwrap_or_else(|e| e.into_inner());
        let done = seen.get_or_insert_with(HashMap::new).entry(main.clone()).or_default();
        if size < done.read {
            *done = Done::default();
        }
        const PART: u64 = 16_000_000;
        while done.read < size {
            // 조각 경계에 걸린 표시를 놓치지 않게 조금 겹쳐 읽는다
            let from = done.read.saturating_sub(200);
            let Some(text) = read_range(&main, from, PART) else { break };
            done.take(&text);
            done.read = (from + PART).min(size);
        }
        let left = unfinished(done, launched);
        if !left.is_empty() {
            out.insert(id, left);
        }
    }
    out
}

pub fn steps(session_id: &str) -> Vec<(String, String)> {
    let found = fs::read_dir(home().join(".claude/projects")).ok().and_then(|dirs| dirs.flatten().map(|project| project.path().join(format!("{session_id}.jsonl"))).find(|path| path.is_file()));
    let Some(path) = found else { return Vec::new() };
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    read_range(&path, size.saturating_sub(TAIL_BYTES), TAIL_BYTES).map(|tail| steps_of(&tail)).unwrap_or_default()
}

/// 세션에서 내가 마지막으로 한 말과 그 답. 엉뚱한 세션에 친 말을 다른 줄기로 옮길 때와 "내가 할 일이 있나"를 판정할 때 쓴다.
/// 오래 일한 차례는 내 말이 기록 끝에서 멀다. 내 말이 나올 때까지 앞으로 넓혀 읽는다
#[tauri::command(async)]
pub fn last_exchange(session_id: String) -> Option<(String, String)> {
    const MOST: u64 = 40_000_000;
    let path = transcript(&session_id)?;
    let size = fs::metadata(&path).ok()?.len();
    let mut len = TAIL_BYTES;
    loop {
        let found = last_exchange_of(&read_range(&path, size.saturating_sub(len), len)?);
        if found.is_some() || len >= size || len >= MOST {
            return found;
        }
        len = (len * 4).min(MOST);
    }
}

fn last_exchange_of(tail: &str) -> Option<(String, String)> {
    let mut asked: Option<String> = None;
    let mut reply = String::new();
    for line in tail.lines() {
        if !line.contains("\"type\":\"user\"") && !line.contains("\"type\":\"assistant\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if let Some(said) = my_words(&v) {
            asked = Some(said);
            reply.clear();
        } else if v["type"] == "assistant" && v["isSidechain"] != true && asked.is_some() {
            let text = v["message"]["content"].as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n");
            if !text.trim().is_empty() {
                reply = text.trim().to_string();
            }
        }
    }
    asked.map(|asked| (asked, reply))
}

fn transcript(session_id: &str) -> Option<PathBuf> {
    fs::read_dir(home().join(".claude/projects")).ok()?.flatten().map(|project| project.path().join(format!("{session_id}.jsonl"))).find(|path| path.is_file())
}

/// 이 프로세스(claude)가 지금 쓰는 세션, 프로세스가 뜬 때(ms), 하는 일(idle, busy, 뒤에서 명령이 돌면 shell).
/// 세션 안에서 /branch, /clear, /resume을 하면 띄울 때의 ID와 달라진다.
/// Claude Code가 프로세스마다 ~/.claude/sessions/<pid>.json에 적어 둔다
pub fn live_session(pid: u32) -> Option<(String, u64, String)> {
    live_session_of(&fs::read_to_string(home().join(".claude/sessions").join(format!("{pid}.json"))).ok()?)
}

fn live_session_of(text: &str) -> Option<(String, u64, String)> {
    let v: Value = serde_json::from_str(text).ok()?;
    Some((v["sessionId"].as_str()?.to_owned(), v["startedAt"].as_u64()?, v["status"].as_str().unwrap_or("").to_owned()))
}

/// 터미널이 옮겨 간 세션(id)이 앞 세션(from)에서 갈라져 나왔는가. 아직 대화 기록이 없으면 None: 이어 열 수 없으니 따라가지 않는다
#[tauri::command(async)]
pub fn session_moved(id: String, from: String) -> Option<bool> {
    Some(forked_from(&read_range(&transcript(&id)?, 0, TAIL_BYTES)?, &from))
}

fn forked_from(head: &str, from: &str) -> bool {
    head.lines().filter(|line| line.contains("\"forkedFrom\"")).filter_map(|line| serde_json::from_str::<Value>(line).ok()).any(|v| v["forkedFrom"]["sessionId"] == from)
}

#[tauri::command(async)]
pub fn ledger_scan(works_command: Option<String>) -> Ledger {
    let mut sessions = scan_sessions();
    let mut repos: HashMap<String, (String, String)> = HashMap::new();
    for s in &mut sessions {
        (s.repo, s.owner) = repos.entry(s.cwd.clone()).or_insert_with(|| repo_name(&s.cwd)).clone();
    }
    Ledger { sessions, works: load_works(works_command) }
}

/// 글 안에서 이 폴더를 가리키는 곳이 있는가. "/a/repo"가 "/a/repo-t75"에도 걸리지 않게 뒤 글자를 본다
fn mentions(text: &str, dir: &str) -> bool {
    let mut from = 0;
    while let Some(at) = text[from..].find(dir) {
        let end = from + at + dir.len();
        let next = text[end..].chars().next();
        if !next.is_some_and(|c| c.is_alphanumeric() || c == '-' || c == '_' || c == '.') {
            return true;
        }
        from = end;
    }
    false
}

/// 최근 도구 호출들이 가리킨 폴더들(dirs의 번호)에서, 세션이 지금 일하는 폴더를 고른다.
/// 최근 것 열두 번 가운데 과반이 한 폴더를 가리키면 그 폴더다. 근거가 셋도 안 되면 정하지 않는다
fn pick_workdir(refs: &[usize], count: usize) -> Option<usize> {
    let recent = &refs[refs.len().saturating_sub(12)..];
    if recent.len() < 3 {
        return None;
    }
    (0..count).map(|i| (i, recent.iter().filter(|r| **r == i).count())).max_by_key(|(_, n)| *n).filter(|(_, n)| n * 2 > recent.len()).map(|(i, _)| i)
}

/// 세션이 실제로 일하는 폴더와 그 브랜치. 세션을 연 폴더(cwd)와 다를 때만 돌려준다.
/// 세션이 중간에 같은 레포의 다른 워크트리로 옮겨 일하는 일이 있다(메인 폴더의 브랜치가 밖에서 바뀌었을 때 등).
/// 대화 기록 끝의 도구 호출(파일 경로, 명령)이 어느 워크트리를 가리키는지 세어서 정한다
#[tauri::command(async)]
pub fn session_workdir(session_id: String, cwd: String) -> Option<(String, String)> {
    let listing = std::process::Command::new("git").args(["-C", &cwd, "worktree", "list", "--porcelain"]).output().ok()?;
    let mut trees: Vec<(String, String)> = Vec::new();
    let mut at = String::new();
    for line in String::from_utf8_lossy(&listing.stdout).lines() {
        if let Some(dir) = line.strip_prefix("worktree ") {
            at = dir.to_owned();
        } else if let Some(name) = line.strip_prefix("branch refs/heads/") {
            trees.push((at.clone(), name.to_owned()));
        }
    }
    if trees.len() < 2 {
        return None;
    }
    let projects = home().join(".claude/projects");
    let path = fs::read_dir(projects).ok()?.flatten().map(|project| project.path().join(format!("{session_id}.jsonl"))).find(|path| path.is_file())?;
    let size = fs::metadata(&path).ok()?.len();
    let tail = read_range(&path, size.saturating_sub(TAIL_BYTES), TAIL_BYTES)?;
    let mut refs: Vec<usize> = Vec::new();
    for line in tail.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if v["type"] != "assistant" || v["isSidechain"] == true {
            continue;
        }
        for part in v["message"]["content"].as_array().into_iter().flatten().filter(|p| p["type"] == "tool_use") {
            let input = &part["input"];
            let text = ["file_path", "path", "notebook_path", "command"].iter().filter_map(|k| input[*k].as_str()).collect::<Vec<_>>().join("\n");
            // 가장 긴 경로가 맞는 폴더가 그 호출이 가리킨 곳이다
            if let Some((i, _)) = trees.iter().enumerate().filter(|(_, (dir, _))| mentions(&text, dir)).max_by_key(|(_, (dir, _))| dir.len()) {
                refs.push(i);
            }
        }
    }
    let (dir, branch) = &trees[pick_workdir(&refs, trees.len())?];
    if dir.trim_end_matches('/') == cwd.trim_end_matches('/') { None } else { Some((dir.clone(), branch.clone())) }
}

#[cfg(test)]
mod owner_tests {
    use super::*;

    #[test]
    fn reads_the_origin_url() {
        let config = "[core]\n\tbare = false\n[remote \"upstream\"]\n\turl = git@github.com:other/x.git\n[remote \"origin\"]\n\turl = git@github.com:me/x.git\n";
        assert_eq!(origin_url(config), Some("git@github.com:me/x.git"));
        assert_eq!(origin_url("[core]\n\turl = nope\n"), None, "origin이 없으면 없다");
    }
}

#[cfg(test)]
mod workdir_tests {
    use super::*;

    #[test]
    fn mentions_respects_folder_boundaries() {
        assert!(mentions("git -C /a/repo-t75 status", "/a/repo-t75"));
        assert!(mentions("/a/repo-t75/src/x.kt", "/a/repo-t75"));
        assert!(!mentions("/a/repo-t75/src/x.kt", "/a/repo"), "앞부분만 같은 다른 폴더는 아니다");
        assert!(mentions("cd /a/repo && ls", "/a/repo"));
    }

    #[test]
    fn picks_the_folder_most_recent_calls_point_at() {
        assert_eq!(pick_workdir(&[0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], 2), Some(1), "최근 호출이 워크트리를 가리킨다");
        assert_eq!(pick_workdir(&[1, 0, 1, 0], 2), None, "반반이면 정하지 않는다");
        assert_eq!(pick_workdir(&[1, 1], 2), None, "근거가 적으면 정하지 않는다");
    }
}

#[cfg(test)]
mod name_tests {
    use super::*;

    #[test]
    fn agents_end_by_their_own_kind_of_mark() {
        let mut done = Done::default();
        done.take("{\"tool_use_id\":\"t1\"}\n<task-notification><tool-use-id>t2</tool-use-id>");
        let launched = vec![("t1".into(), "앞, 끝남".into(), false), ("t2".into(), "뒤, 끝남".into(), true), ("t3".into(), "뒤, 도는 중".into(), true), ("t1".into(), "뒤인데 시작 결과만 있음".into(), true)];
        assert_eq!(unfinished(&done, launched), vec!["뒤, 도는 중".to_owned(), "뒤인데 시작 결과만 있음".to_owned()]);
    }

    #[test]
    fn steps_start_after_my_last_message() {
        let tail = [
            r#"{"type":"user","message":{"content":"첫 일"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/a/old.rs"}}]}}"#,
            r#"{"type":"user","message":{"content":"다음 일"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"한글로 길게 말한다\n둘째 줄"},{"type":"tool_use","name":"Bash","input":{"command":"npm test","description":"테스트 돌리기"}}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"ok"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Edit","input":{"file_path":"/a/b/md.ts"}}]}}"#,
        ]
        .join("\n");
        let want: Vec<(String, String)> = [("me", "다음 일"), ("say", "한글로 길게 말한다"), ("Bash", "테스트 돌리기"), ("Edit", "md.ts")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        assert_eq!(steps_of(&tail), want);
    }

    #[test]
    fn names_from_markdown_links() {
        let mut names = std::collections::HashMap::new();
        collect_md_names(r#"{"text":"- 보기: [정산 흐름 v2 (그림)](https://claude.ai/artifact/AbCdEf123) 그리고 [https://x](https://claude.ai/artifact/Zz99)"}"#, &mut names);
        assert_eq!(names.get("https://claude.ai/artifact/AbCdEf123").map(String::as_str), Some("정산 흐름 v2 (그림)"));
        assert!(!names.contains_key("https://claude.ai/artifact/Zz99"));
    }

    #[test]
    fn markdown_link_followed_by_long_korean_text() {
        // 주소 뒤 200바이트 자리가 한글 글자 가운데에 걸리는 글. 전에는 여기서 죽었다
        for pad in 0..4 {
            let text = format!("[이름](https://claude.ai/artifact/AbCdEf123){}{}", "a".repeat(pad), "가나다라마바사".repeat(40));
            let mut names = std::collections::HashMap::new();
            collect_md_names(&text, &mut names);
            assert_eq!(names.len(), 1);
        }
    }

    #[test]
    fn names_from_publish() {
        let mut pending = std::collections::HashMap::new();
        let mut names = std::collections::HashMap::new();
        let call: Value = serde_json::from_str(r#"{"message":{"content":[{"type":"tool_use","id":"t1","name":"Artifact","input":{"file_path":"/nonexistent/a.html","description":"환불 계산 흐름 한 장"}}]}}"#).unwrap();
        let result: Value = serde_json::from_str(r#"{"message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"Published /nonexistent/a.html at https://claude.ai/artifact/AbCdEf123 (Version 1)"}]}}"#).unwrap();
        collect_names(&call, &mut pending, &mut names);
        collect_names(&result, &mut pending, &mut names);
        assert_eq!(names.get("https://claude.ai/artifact/AbCdEf123").map(String::as_str), Some("환불 계산 흐름 한 장"));
    }
}

#[cfg(test)]
mod order_tests {
    use super::*;

    #[test]
    fn iso_to_unix_seconds() {
        assert_eq!(iso_secs("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_secs("2026-12-03T04:43:26.512Z"), Some(1_796_273_006));
        assert_eq!(iso_secs("2024-02-29T12:00:00Z"), Some(1_709_208_000));
        assert_eq!(iso_secs("nope"), None);
    }

    fn row(u: &str, p: &str, t: u64) -> (String, String, u64) {
        (u.into(), p.into(), t)
    }

    #[test]
    fn two_writers_are_a_split_but_rewinds_and_parallel_tools_are_not() {
        // 두 곳에서 이어 써서 두 갈래가 번갈아 자란다
        let both = [row("p", "", 0), row("a1", "p", 10), row("b1", "p", 10), row("a2", "a1", 20), row("b2", "b1", 25), row("a3", "a2", 30), row("b3", "b2", 35)];
        assert!(split_live(&both));
        // 되감기: 옛 갈래가 끝난 뒤에 새 갈래가 시작한다
        let rewind = [row("p", "", 0), row("a1", "p", 10), row("a2", "a1", 20), row("a3", "a2", 30), row("b1", "p", 40), row("b2", "b1", 50), row("b3", "b2", 60)];
        assert!(!split_live(&rewind));
        // 함께 부른 도구: 한쪽은 결과 하나로 끝난다
        let tools = [row("p", "", 0), row("r1", "p", 1), row("r2", "p", 1), row("x", "r2", 2), row("y", "x", 3), row("z", "y", 4)];
        assert!(!split_live(&tools));
    }
}

#[cfg(test)]
mod turn_tools_tests {
    use super::*;

    #[test]
    fn only_tools_after_my_last_message() {
        let tail = [
            r#"{"type":"user","message":{"content":"first"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"old"}}]}}"#,
            r#"{"type":"user","message":{"content":"second"}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"ok"},{"type":"tool_use","name":"Write","input":{"file_path":"a.sql","content":"x"}}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"<done>"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"psql -f a.sql"}}]}}"#,
        ]
        .join("\n");
        let names: Vec<String> = turn_tools_of(&tail).into_iter().map(|(n, _)| n).collect();
        assert_eq!(names, ["Write", "Bash"]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn last_exchange_skips_notifications_and_needs_my_words() {
        let mine = r#"{"type":"user","origin":{"kind":"human"},"message":{"content":"배포해"}}"#;
        let rest = [
            r#"{"type":"user","origin":{"kind":"task-notification"},"message":{"content":"빌드 끝"}}"#,
            r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"곁가지"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"배포했다"}]}}"#,
            r#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash"}]}}"#,
        ]
        .join("\n");
        assert_eq!(last_exchange_of(&format!("{mine}\n{rest}")), Some(("배포해".into(), "배포했다".into())));
        // 내 말이 읽은 범위 밖이면 None이라 더 앞까지 읽는다
        assert_eq!(last_exchange_of(&rest), None);
    }

    #[test]
    fn follows_a_branched_session() {
        assert_eq!(live_session_of(r#"{"pid":7,"sessionId":"new","startedAt":1797948236659,"status":"idle"}"#), Some(("new".into(), 1797948236659, "idle".into())));
        assert_eq!(live_session_of("{"), None);
        let head = "{\"type\":\"session-owner\"}\n{\"type\":\"user\",\"forkedFrom\":{\"sessionId\":\"old\",\"messageUuid\":\"m\"}}";
        assert!(forked_from(head, "old"));
        assert!(!forked_from(head, "other"));
    }

    #[test]
    fn past_exchanges_keep_the_last_reply_of_each_turn() {
        let log = [
            r#"{"type":"user","origin":{"kind":"human"},"timestamp":"2026-01-01T00:00:00Z","message":{"content":"첫 일"}}"#,
            r#"{"type":"assistant","timestamp":"2026-01-01T00:00:01Z","message":{"content":[{"type":"text","text":"보는 중"}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","content":"x"}]}}"#,
            r#"{"type":"user","origin":{"kind":"task-notification"},"message":{"content":"<task-notification>끝</task-notification>"}}"#,
            r#"{"type":"assistant","timestamp":"2026-01-01T00:00:09Z","message":{"content":[{"type":"text","text":"끝났다"}]}}"#,
            r#"{"type":"assistant","isSidechain":true,"message":{"content":[{"type":"text","text":"곁가지"}]}}"#,
            r#"{"type":"user","origin":{"kind":"human"},"message":{"content":"<pasted_content id=\"a\">\n로그\n</pasted_content>\n이거 봐줘"}}"#,
        ]
        .join("\n");
        let list = exchanges_of(&log);
        assert_eq!(list.iter().map(|e| (e.said.as_str(), e.text.as_str())).collect::<Vec<_>>(), [("첫 일", "끝났다"), ("로그\n이거 봐줘", "")]);
        assert_eq!(list[0].at, iso_secs("2026-01-01T00:00:09Z").unwrap());
    }
}

#[cfg(test)]
mod said_tests {
    use super::*;

    /// 최근 것부터, 오래된 것은 빼고, 그만두라면 멈추고, 예산만큼만 읽는다
    #[test]
    fn finds_recent_transcripts_that_contain_the_words() {
        let root = std::env::temp_dir().join(format!("julgi-said-{}", std::process::id()));
        let project = root.join("p");
        fs::create_dir_all(&project).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(90 * 86400);
        for (name, text, aged) in [("a", "게이트웨이 타임아웃을 늘렸다", false), ("b", "다른 얘기", false), ("c", "예전에도 게이트웨이 타임아웃", true)] {
            let path = project.join(format!("{name}.jsonl"));
            fs::write(&path, text).unwrap();
            if aged {
                fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
            }
        }
        let needle = "게이트웨이 타임아웃".as_bytes();
        let since = Some(std::time::SystemTime::now() - std::time::Duration::from_secs(60 * 86400));
        assert_eq!(transcripts_with(&root, needle, since, u64::MAX, &|| true), ["a"]);
        assert_eq!(transcripts_with(&root, needle, None, u64::MAX, &|| true), ["a", "c"]);
        assert!(transcripts_with(&root, needle, None, u64::MAX, &|| false).is_empty());
        assert!(transcripts_with(&root, needle, None, 0, &|| true).is_empty());
        assert!(transcripts_with(&root, "짧".as_bytes(), None, u64::MAX, &|| true).is_empty());
        // 영어 대소문자는 가리지 않는다
        fs::write(project.join("e.jsonl"), "the Gateway TimeOut again").unwrap();
        assert_eq!(transcripts_with(&root, b"gateway timeout", None, u64::MAX, &|| true), ["e"]);
        assert_eq!(transcripts_with(&root, b"GATEWAY TIMEOUT", None, u64::MAX, &|| true), ["e"]);
        let _ = fs::remove_file(project.join("e.jsonl"));
        // 조각 경계(1MB)에 걸친 말도 찾는다
        let mut big = vec![b'x'; (1 << 20) - 5];
        big.extend(needle);
        big.extend(vec![b'y'; 3 << 20]);
        fs::write(project.join("d.jsonl"), &big).unwrap();
        assert_eq!(transcripts_with(&root, needle, since, u64::MAX, &|| true).len(), 2);
        let _ = fs::remove_file(project.join("d.jsonl"));
        let _ = fs::remove_file(project.join("a.jsonl"));
        let _ = fs::remove_file(project.join("b.jsonl"));
        let _ = fs::remove_file(project.join("c.jsonl"));
        let _ = fs::remove_dir(&project);
        let _ = fs::remove_dir(&root);
    }
}

#[cfg(test)]
mod said_real {
    use super::*;

    /// 진짜 기록에서 얼마나 걸리는지 잰다. 평소에는 안 돈다: `cargo test said_real -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn times_a_search_over_my_own_transcripts() {
        let since = Some(std::time::SystemTime::now() - std::time::Duration::from_secs(60 * 86400));
        for words in ["게이트웨이 타임아웃", "세션", "zzz-no-such-words-zzz"] {
            let at = std::time::Instant::now();
            let hits = transcripts_with(&home().join(".claude/projects"), words.as_bytes(), since, u64::MAX, &|| true);
            println!("{words:?}: {} hits in {:?}", hits.len(), at.elapsed());
        }
    }
}
