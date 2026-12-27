//! 세션이 코드를 고치는 자리를 안전하게 마련하고, 무엇을 고쳤는지 보여 준다.
//! 일감을 맡은 세션은 레포의 작업 폴더가 아니라 따로 딴 워크트리에서 일한다.
//! 기본 브랜치가 더럽혀지지 않고, 같은 레포의 일감 여럿이 서로 덮어쓰지 않는다.
use crate::lang::say;
use std::{path::PathBuf, process::Command};

use serde::Serialize;

fn home() -> PathBuf {
    PathBuf::from(std::env::var("HOME").unwrap_or_default())
}

/// 레포 이름. 워크트리에서 불러도 본 레포의 이름이 나오게, 공통 .git 폴더의 부모 폴더 이름을 쓴다 (julgi sql 명령도 같은 식으로 센다)
#[tauri::command]
pub fn repo_key(path: String) -> Option<String> {
    let common = git(&path, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
    let common = std::path::Path::new(&common);
    let root = if common.file_name()? == ".git" { common.parent()? } else { common };
    Some(root.file_name()?.to_string_lossy().into_owned())
}

fn git(dir: &str, args: &[&str]) -> Option<String> {
    // 한글 같은 글자가 든 경로를 "\355\225…"로 바꿔 적지 않게 한다. 바꿔 적힌 이름은 화면에서 읽을 수도, 파일 이름으로 가를 수도 없다
    Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "core.quotepath=false"])
        .args(args)
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim_end().to_owned())
}

/// 레포에 `julgi/<name>` 브랜치의 워크트리를 만든다. 지금 체크아웃된 커밋에서 갈라진다.
/// 돌려주는 값은 워크트리 폴더. git 레포가 아니면 오류
#[tauri::command(async)]
/// branch를 주면 그 이름으로, 원격 기본 브랜치(origin/HEAD)에서 딴다(티켓으로 시작할 때). 없으면 julgi/이름으로 지금 HEAD에서 딴다(일감)
pub fn worktree_add(repo: String, name: String, branch: Option<String>) -> Result<String, String> {
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') || name.is_empty() {
        return Err(say(&format!("쓸 수 없는 이름: {name}"), &format!("Name not allowed: {name}")));
    }
    if let Some(b) = &branch {
        if b.is_empty() || b.starts_with('-') || !b.chars().all(|c| c.is_ascii_alphanumeric() || "-_/.".contains(c)) || b.contains("..") {
            return Err(say(&format!("쓸 수 없는 브랜치 이름: {b}"), &format!("Branch name not allowed: {b}")));
        }
    }
    let top = git(&repo, &["rev-parse", "--show-toplevel"]).ok_or_else(|| say("git 레포가 아니다", "Not a git repository"))?;
    let folder = PathBuf::from(&top).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let dir = home().join(".julgi/worktrees").join(folder).join(&name);
    if let Some(parent) = dir.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let path = dir.to_string_lossy().into_owned();
    let base = if branch.is_some() { git(&top, &["rev-parse", "--abbrev-ref", "origin/HEAD"]).unwrap_or_else(|| "HEAD".into()) } else { "HEAD".into() };
    let out = Command::new("git")
        .args(["-C", &top, "worktree", "add", "-b", &branch.clone().unwrap_or_else(|| format!("julgi/{name}")), &path, &base])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_owned());
    }
    Ok(path)
}

/// 워크트리를 치운다. 고친 것이 하나도 없을 때만(파일도 커밋도) 폴더와 브랜치를 지운다.
/// 고친 것이 있으면 그대로 두고 false를 돌려준다
#[tauri::command(async)]
pub fn worktree_drop(path: String) -> bool {
    // Julgi가 만든 워크트리만 건드린다
    if !path.starts_with(&home().join(".julgi/worktrees").to_string_lossy().into_owned()) {
        return false;
    }
    let clean = git(&path, &["status", "--porcelain"]).is_some_and(|s| s.is_empty());
    let branch = git(&path, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap_or_default();
    // 갈라진 뒤에 쌓은 커밋이 있는가: 이 브랜치에만 있는 커밋을 센다
    let ahead = git(&path, &["rev-list", "--count", "HEAD", "--not", "--exclude", &format!("refs/heads/{branch}"), "--branches", "--remotes"])
        .and_then(|n| n.parse::<u32>().ok())
        .unwrap_or(1);
    if !clean || ahead > 0 || !branch.starts_with("julgi/") {
        return false;
    }
    let Some(common) = git(&path, &["rev-parse", "--path-format=absolute", "--git-common-dir"]) else { return false };
    let main = PathBuf::from(common).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    git(&main, &["worktree", "remove", &path]).is_some() && git(&main, &["branch", "-D", &branch]).is_some()
}

/// 작업 폴더 하나에서 바뀐 것
#[derive(Serialize)]
pub struct Changes {
    branch: String,
    /// "상태 경로" 줄들 (git status --porcelain)
    files: Vec<String>,
    /// 기본 브랜치에서 갈라진 뒤 쌓은 커밋 제목들
    commits: Vec<String>,
    /// 갈라진 곳부터 지금 작업 폴더까지의 변경 (길면 자른다)
    diff: String,
    cut: bool,
    /// 잘려서 diff에 들지 못한 파일들: "더한 줄\t뺀 줄\t경로" (git diff --numstat). 내용은 못 보여도 무엇이 더 바뀌었는지는 알린다
    rest: Vec<String>,
}

/// 이 폴더의 세션이 무엇을 고쳤는지: 커밋하지 않은 것과, 기본 브랜치에서 갈라진 뒤 커밋한 것을 합쳐서
#[tauri::command(async)]
pub fn repo_changes(path: String) -> Option<Changes> {
    let branch = git(&path, &["rev-parse", "--abbrev-ref", "HEAD"])?;
    // 빈칸이 든 이름은 git이 따옴표로 싼다. 풀어서 준다 ("XY 경로"에서 경로만)
    let files: Vec<String> = git(&path, &["status", "--porcelain"])
        .unwrap_or_default()
        .lines()
        .map(|line| match line.get(3..).and_then(|p| p.strip_prefix('"')).and_then(|p| p.strip_suffix('"')) {
            Some(inner) if !inner.contains("\" -> ") => format!("{}{}", &line[..3], unquote(inner)),
            _ => line.to_owned(),
        })
        .collect();
    // 갈라진 곳: 원격의 기본 브랜치와의 공통 조상. 없으면 지금 커밋(커밋하지 않은 것만 보인다)
    let base = git(&path, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
        .and_then(|head| git(&path, &["merge-base", "HEAD", &head]))
        .unwrap_or_else(|| "HEAD".into());
    let commits: Vec<String> = git(&path, &["log", "--format=%s", &format!("{base}..HEAD")]).unwrap_or_default().lines().take(30).map(str::to_owned).collect();
    let full = git(&path, &["diff", &base]).unwrap_or_default();
    const MAX: usize = 120_000;
    let cut = full.len() > MAX;
    let diff: String = if cut { full.chars().take(MAX).collect() } else { full };
    let rest = if cut { left_out(&diff, &git(&path, &["diff", "--numstat", &base]).unwrap_or_default()) } else { Vec::new() };
    Some(Changes { branch, files, commits, diff, cut, rest })
}

/// git이 따옴표로 싸서 적은 경로를 원래 글자로 되돌린다: "\355\225\234" 같은 8진수 바이트, \", \\, \t, \n
pub(crate) fn unquote(quoted: &str) -> String {
    let (bytes, mut out, mut i) = (quoted.as_bytes(), Vec::with_capacity(quoted.len()), 0);
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            let octal = bytes.get(i + 1..i + 4).filter(|d| d.iter().all(|c| (b'0'..=b'7').contains(c)));
            if let Some(d) = octal {
                out.push(((d[0] - b'0') << 6) | ((d[1] - b'0') << 3) | (d[2] - b'0'));
                i += 4;
                continue;
            }
            out.push(match bytes[i + 1] {
                b't' => b'\t',
                b'n' => b'\n',
                other => other,
            });
            i += 2;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 변경의 파일 머리줄에서 따옴표로 싼 이름을 푼다: `diff --git "a/\355…" "b/\355…"` → `diff --git a/한글 b/한글`
pub(crate) fn plain_names(diff: &str) -> String {
    let mut out = String::with_capacity(diff.len());
    for line in diff.split_inclusive('\n') {
        let body = line.trim_end_matches(['\n', '\r']);
        // 두 이름 가운데 따옴표로 싼 쪽만 푼다. 한쪽만 싸인 것은 영문 이름을 한글 이름으로 바꾼 파일이다
        let names = body.strip_prefix("diff --git ").and_then(|rest| {
            if let Some(both) = rest.strip_prefix('"').and_then(|x| x.strip_suffix('"')).and_then(|x| x.split_once("\" \"")) {
                Some((unquote(both.0), unquote(both.1)))
            } else if let Some((a, b)) = rest.strip_prefix('"').and_then(|x| x.split_once("\" b/")) {
                Some((unquote(a), format!("b/{b}")))
            } else {
                rest.strip_suffix('"').and_then(|x| x.split_once(" \"b/")).map(|(a, b)| (a.to_owned(), unquote(&format!("b/{b}"))))
            }
        });
        match names {
            Some((a, b)) => {
                out.push_str(&format!("diff --git {a} {b}"));
                out.push_str(&line[body.len()..]);
            }
            None => out.push_str(line),
        }
    }
    out
}

/// 잘린 diff에 들지 못한 파일의 numstat 줄들. 둘 다 같은 차례(경로순)로 나오니 앞에서부터 센다
fn left_out(diff: &str, numstat: &str) -> Vec<String> {
    let shown = diff.lines().filter(|l| l.starts_with("diff --git ")).count();
    numstat.lines().skip(shown).map(str::to_owned).collect()
}

#[cfg(test)]
mod cut_tests {
    #[test]
    fn a_korean_file_name_is_shown_as_it_is() {
        let dir = std::env::temp_dir().join(format!("julgi-kr-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let sh = |args: &[&str]| assert!(std::process::Command::new("git").current_dir(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).status().unwrap().success());
        sh(&["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("한글 파일.md"), "one\n").unwrap();
        sh(&["add", "."]);
        sh(&["commit", "-qm", "one"]);
        std::fs::write(dir.join("한글 파일.md"), "one\ntwo\n").unwrap();
        let changes = super::repo_changes(dir.to_string_lossy().into_owned()).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert!(changes.diff.starts_with("diff --git a/한글 파일.md b/한글 파일.md"), "{}", changes.diff);
        assert_eq!(changes.files, [" M 한글 파일.md"]);
    }

    #[test]
    fn quoted_names_are_put_back() {
        assert_eq!(super::unquote(r#"a/\355\225\234\352\270\200 \"x\"\\y"#), "a/한글 \"x\"\\y");
        let diff = "diff --git \"a/\\355\\225\\234.md\" \"b/\\355\\225\\234.md\"\n+\"그대로\"\ndiff --git a/x b/x\n";
        assert_eq!(super::plain_names(diff), "diff --git a/한.md b/한.md\n+\"그대로\"\ndiff --git a/x b/x\n");
        // 한쪽 이름만 싸여 있어도 푼다
        assert_eq!(super::plain_names("diff --git a/old.md \"b/\\355\\225\\234.md\"\n"), "diff --git a/old.md b/한.md\n");
        assert_eq!(super::plain_names("diff --git \"a/\\355\\225\\234.md\" b/new.md\n"), "diff --git a/한.md b/new.md\n");
    }

    #[test]
    fn files_past_the_cut_are_still_named() {
        let diff = "diff --git a/a b/a\n@@\n+x\ndiff --git a/b b/b\n@@\n+y";
        assert_eq!(super::left_out(diff, "1\t0\ta\n1\t0\tb\n9\t2\tc\n-\t-\td.png"), ["9\t2\tc", "-\t-\td.png"]);
        assert!(super::left_out(diff, "1\t0\ta\n1\t0\tb").is_empty());
    }
}

/// 낱말들이 이 레포의 코드에 아직 있는가. 브레인 노트가 가리키는 이름이 사라졌는지 보는 데 쓴다
#[tauri::command(async)]
pub fn repo_has(path: String, words: Vec<String>) -> Vec<bool> {
    words
        .iter()
        .map(|word| Command::new("git").args(["-C", &path, "grep", "-q", "-I", "-F", "-e", word]).status().is_ok_and(|s| s.success()))
        .collect()
}

/// 이 폴더에서 바뀐 양: 파일 수, 더한 줄, 뺀 줄, 그리고 변경이 달라졌는지 알아보는 표시.
/// 답이 끝날 때마다 부르는 것이라 변경 내용은 읽지 않고 세기만 한다
#[tauri::command(async)]
pub fn repo_stat(path: String) -> Option<(u32, u32, u32, String, u32)> {
    git(&path, &["rev-parse", "--is-inside-work-tree"])?;
    let base = git(&path, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
        .and_then(|head| git(&path, &["merge-base", "HEAD", &head]))
        .unwrap_or_else(|| "HEAD".into());
    let numstat = git(&path, &["diff", "--numstat", &base]).unwrap_or_default();
    let untracked = git(&path, &["ls-files", "--others", "--exclude-standard"]).unwrap_or_default();
    let (mut files, mut adds, mut dels) = (0u32, 0u32, 0u32);
    for line in numstat.lines() {
        let mut cols = line.split('\t');
        adds += cols.next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
        dels += cols.next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
        files += 1;
    }
    // git이 모르는 파일은 따로 센다. 세션이 오기 전부터 있던 것일 수 있어서 부르는 쪽이 가린다
    let extra = untracked.lines().count() as u32;
    // 내용이 바뀌면 달라지는 값. 줄 수가 같아도 내용이 다를 수 있어 변경의 해시를 쓴다
    let sig = git(&path, &["diff", &base]).map(|d| {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        d.hash(&mut h);
        untracked.hash(&mut h);
        format!("{:x}", h.finish())
    })?;
    Some((files, adds, dels, sig, extra))
}

/// 지금 작업 폴더의 상태를 찍어 둔다. 작업 폴더와 색인은 건드리지 않고, git에 커밋 객체 하나만 남긴다.
/// 세션이 답을 시작할 때와 끝낼 때 찍어 두면 "이번 답에서 바뀐 것"만 따로 볼 수 있다.
/// 돌려주는 값은 그 커밋. 고친 것이 없으면 지금 커밋(HEAD)이다. git이 모르는 새 파일은 담기지 않는다
#[tauri::command(async)]
pub fn repo_snapshot(path: String, name: String) -> Option<String> {
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') || name.is_empty() {
        return None;
    }
    let made = git(&path, &["stash", "create"]).filter(|sha| !sha.is_empty());
    let sha = match made {
        Some(sha) => sha,
        None => git(&path, &["rev-parse", "HEAD"])?,
    };
    // 가리키는 이름이 없으면 git이 언젠가 치운다. Julgi의 이름 아래에 걸어 둔다
    git(&path, &["update-ref", &format!("refs/julgi/{name}"), &sha]);
    Some(sha)
}

/// 답 하나가 고친 것(from에서 to까지의 변경)만 지금 작업 폴더에서 되돌린다. 그 뒤의 다른 변경은 남는다.
/// 되돌릴 자리가 그 뒤로 또 바뀌었으면 아무것도 건드리지 않고 오류를 낸다(전부 되거나 전혀 안 된다).
/// 되돌리기 직전의 상태를 `refs/julgi/undo-<시각>`에 찍어 두고 그 커밋을 돌려준다. 마음이 바뀌면 `git stash apply <그 커밋>`으로 되살린다.
/// 색인은 건드리지 않는다. git이 모르는 새 파일은 찍힌 적이 없어 되돌려지지 않는다
#[tauri::command(async)]
pub fn repo_undo(path: String, from: String, to: String) -> Result<String, String> {
    let ok = |s: &String| s.chars().all(|c| c.is_ascii_hexdigit()) && s.len() >= 7;
    if !ok(&from) || !ok(&to) {
        return Err(say("되돌릴 범위를 알 수 없다", "Unknown range to undo"));
    }
    // 세션 폴더가 레포 안의 하위 폴더일 수 있다. 거기서 apply하면 그 폴더 밖의 파일은 말없이 건너뛴다. 레포 맨 위에서 한다
    let path = git(&path, &["rev-parse", "--show-toplevel"]).filter(|top| !top.is_empty()).ok_or_else(|| say("git 레포가 아니다", "Not a git repository"))?;
    let patch = Command::new("git").args(["-C", &path, "diff", "--binary", &from, &to]).output().ok().filter(|o| o.status.success()).map(|o| o.stdout).unwrap_or_default();
    if patch.is_empty() {
        return Err(say("이 답에서 바뀐 것이 없다", "This reply changed nothing"));
    }
    let apply = |check: bool| {
        use std::io::Write;
        let mut cmd = Command::new("git");
        cmd.args(["-C", &path, "apply", "-R", "--whitespace=nowarn"]);
        if check {
            cmd.arg("--check");
        }
        let mut child = cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).spawn().ok()?;
        child.stdin.take()?.write_all(&patch).ok()?;
        child.wait().ok().filter(|s| s.success())
    };
    if apply(true).is_none() {
        return Err(say("이 답 뒤에 같은 자리가 또 바뀌어서 이 답만 되돌릴 수 없다. 아무것도 건드리지 않았다", "The same lines changed again after this reply, so it cannot be undone alone. Nothing was touched"));
    }
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let before = repo_snapshot(path.clone(), format!("undo-{at}")).ok_or_else(|| say("지금 상태를 찍어 두지 못해 되돌리지 않았다", "Could not save the current state, so nothing was undone"))?;
    apply(false).map(|_| before).ok_or_else(|| say("되돌리지 못했다", "Could not undo"))
}

/// 찍어 둔 상태(from) 뒤로 이 폴더에 세션이 만들지 않은 이력이 들어왔는가.
/// 다른 터미널에서 브랜치를 바꾸거나 pull·merge를 하면 그렇게 된다. 그러면 from에서 지금까지의 차이에는
/// 남의 커밋이 섞여 있어 "이 세션이 고친 것"이라고 볼 수 없다. 두 가지로 가린다:
/// - from(그때의 커밋, 또는 그 위에 얹은 임시 커밋)이 지금 커밋의 조상이 아니다 → 다른 이력으로 옮겨 갔다
/// - 그 뒤로 쌓인 커밋 가운데 세션이 일을 시작하기(since, 초) 전에 만들어진 것이 있다 → 밖에서 들어온 커밋이다
#[tauri::command(async)]
pub fn repo_moved(path: String, from: String, since: i64) -> bool {
    if !(from.chars().all(|c| c.is_ascii_hexdigit()) && from.len() >= 7) {
        return false;
    }
    // 찍어 둔 커밋을 git이 모르면(치워졌으면) 판단하지 않는다
    if git(&path, &["cat-file", "-t", &from]).is_none() {
        return false;
    }
    let ancestor = |rev: &str| Command::new("git").args(["-C", &path, "merge-base", "--is-ancestor", rev, "HEAD"]).status().is_ok_and(|s| s.success());
    let parent = format!("{from}^");
    let base = if ancestor(&from) { from.clone() } else if ancestor(&parent) { parent } else { return true };
    git(&path, &["log", "--format=%ct", &format!("{base}..HEAD")]).unwrap_or_default().lines().filter_map(|l| l.trim().parse::<i64>().ok()).any(|at| at < since)
}

/// 두 상태 사이의 변경. from이 없으면 기본 브랜치에서 갈라진 곳부터, to가 없으면 지금 작업 폴더까지
#[tauri::command(async)]
pub fn repo_diff(path: String, from: Option<String>, to: Option<String>, file: Option<String>) -> Option<String> {
    // 커밋 이름이거나 HEAD(지금 커밋)만 받는다
    let ok = |s: &String| s == "HEAD" || (s.chars().all(|c| c.is_ascii_hexdigit()) && s.len() >= 7);
    if from.as_ref().is_some_and(|s| !ok(s)) || to.as_ref().is_some_and(|s| !ok(s)) {
        return None;
    }
    let base = match from {
        Some(sha) => sha,
        None => git(&path, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])
            .and_then(|head| git(&path, &["merge-base", "HEAD", &head]))
            .unwrap_or_else(|| "HEAD".into()),
    };
    // 파일 하나를 짚으면 그 파일을 처음부터 끝까지 보여 준다: 바뀐 줄 앞뒤로 파일 전체를 맥락으로 달라고 한다
    let mut args = vec!["diff", "--no-color", if file.is_some() { "-U100000" } else { "-U4" }, base.as_str()];
    if let Some(sha) = to.as_ref() {
        args.push(sha.as_str());
    }
    if let Some(one) = file.as_ref() {
        args.push("--");
        args.push(one.as_str());
    }
    let full = git(&path, &args)?;
    const MAX: usize = 400_000;
    Some(if full.len() > MAX { full.chars().take(MAX).collect() } else { full })
}

/// 브랜치 하나: 기본 브랜치보다 앞선/뒤처진 커밋 수, 마지막 커밋, 그리고 연 MR·PR이 있으면 그것
#[derive(Serialize, Default)]
pub struct Branch {
    name: String,
    ahead: u32,
    behind: u32,
    last: String,
    when: String,
    /// 이 브랜치로 연 MR·PR의 제목, 주소, 상태(열림/머지됨…), CI 결과. 없으면 빈 글자
    mr_title: String,
    mr_url: String,
    mr_state: String,
    ci: String,
}

/// 원격의 오래 사는 브랜치 하나. 이름으로 쓰임새를 짐작한다
#[derive(Serialize, Default)]
pub struct Line {
    name: String,
    /// "개발" | "배포" | "릴리스"
    kind: String,
    /// 기준 브랜치에는 있는데 여기에는 아직 없는 커밋 수
    wait: u32,
    /// 여기에만 있는 커밋 수
    own: u32,
    when: String,
}

/// 태그 하나. wait: 이 태그 뒤로 기준 브랜치에 쌓인 커밋 수
#[derive(Serialize, Default)]
pub struct Tag {
    name: String,
    when: String,
    wait: u32,
    /// rc·alpha·beta 같은 시험판이 아닌가
    stable: bool,
}

/// 브랜치 이름으로 쓰임새를 짐작한다. 회사마다 다르니 흔한 이름만 안다
fn line_kind(name: &str) -> &'static str {
    const DEV: [&str; 3] = ["develop", "dev", "development"];
    const DEPLOY: [&str; 12] = ["main", "master", "release", "stage", "staging", "real", "prod", "production", "int", "qa", "live", "preview"];
    if DEV.contains(&name) {
        "개발"
    } else if DEPLOY.contains(&name) || name.starts_with("deploy/") {
        "배포"
    } else if name.starts_with("release/") || name.starts_with("release-") {
        "릴리스"
    } else {
        ""
    }
}

/// 레포 하나의 지금 상태. 어느 브랜치에 있고, 무엇이 안 올라갔고, 어떤 브랜치와 MR이 살아 있는지
#[derive(Serialize, Default)]
pub struct RepoState {
    branch: String,
    default: String,
    /// 커밋하지 않은 파일 수
    dirty: u32,
    /// 원격의 같은 브랜치보다 앞선/뒤처진 커밋 수 (원격에 없으면 -1)
    ahead: i32,
    behind: i32,
    branches: Vec<Branch>,
    /// 이 레포에서 딴 워크트리들: (폴더, 브랜치)
    worktrees: Vec<(String, String)>,
    /// 원격이 어디인가: "gitlab" | "github" | ""
    forge: String,
    /// 기준 브랜치에서 갈라져 굴러가는 줄기들: 개발·배포·릴리스 브랜치
    lines: Vec<Line>,
    /// 최근 태그와 최근 정식 태그 (같으면 하나)
    tags: Vec<Tag>,
    /// 지금 브랜치가 기준 브랜치에서 갈라져 나온 커밋. 기준 브랜치 위에 있으면 빈 글자
    fork: String,
}

/// 레포의 지금 상태를 git으로 읽는다. 빠르다. MR·PR은 여기서 읽지 않는다(repo_mrs)
#[tauri::command(async)]
pub fn repo_state(path: String) -> Option<RepoState> {
    let branch = git(&path, &["rev-parse", "--abbrev-ref", "HEAD"])?;
    let default = git(&path, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).unwrap_or_default();
    let dirty = git(&path, &["status", "--porcelain"]).map_or(0, |s| s.lines().filter(|l| !l.starts_with("??")).count() as u32);
    let pair = |range: &str| -> Option<(u32, u32)> {
        let out = git(&path, &["rev-list", "--left-right", "--count", range])?;
        let mut cols = out.split_whitespace();
        Some((cols.next()?.parse().ok()?, cols.next()?.parse().ok()?))
    };
    let (ahead, behind) = pair(&format!("HEAD...origin/{branch}")).map_or((-1, -1), |(a, b)| (a as i32, b as i32));
    let mut branches = Vec::new();
    // 최근에 손댄 순으로 열두 개까지. 기본 브랜치와 견줘 얼마나 벌어졌는지 센다
    let listing = git(&path, &["for-each-ref", "--sort=-committerdate", "--count=12", "--format=%(refname:short)\t%(subject)\t%(committerdate:relative)", "refs/heads"]).unwrap_or_default();
    for line in listing.lines() {
        let mut cols = line.splitn(3, '\t');
        let name = cols.next().unwrap_or("").to_owned();
        let last = cols.next().unwrap_or("").chars().take(70).collect();
        let when = cols.next().unwrap_or("").to_owned();
        let (a, b) = if default.is_empty() { (0, 0) } else { pair(&format!("{name}...{default}")).unwrap_or((0, 0)) };
        branches.push(Branch { name, ahead: a, behind: b, last, when, ..Default::default() });
    }
    let mut worktrees = Vec::new();
    let mut at = String::new();
    for line in git(&path, &["worktree", "list", "--porcelain"]).unwrap_or_default().lines() {
        if let Some(dir) = line.strip_prefix("worktree ") {
            at = dir.to_owned();
        } else if let Some(name) = line.strip_prefix("branch refs/heads/") {
            worktrees.push((at.clone(), name.to_owned()));
        }
    }
    let mut lines: Vec<Line> = Vec::new();
    let mut tags: Vec<Tag> = Vec::new();
    if !default.is_empty() {
        // 최근에 손댄 순이라, 릴리스 브랜치는 맨 처음 나온 것 하나(가장 최근 것)만 남긴다
        let remotes = git(&path, &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)\t%(committerdate:relative)", "refs/remotes/origin"]).unwrap_or_default();
        for line in remotes.lines() {
            let Some((full, when)) = line.split_once('\t') else { continue };
            let name = full.trim_start_matches("origin/");
            let kind = line_kind(name);
            if kind.is_empty() || full == default || (kind == "릴리스" && lines.iter().any(|l| l.kind == "릴리스")) || lines.len() >= 12 {
                continue;
            }
            let (wait, own) = pair(&format!("{default}...{full}")).unwrap_or((0, 0));
            lines.push(Line { name: name.to_owned(), kind: kind.to_owned(), wait, own, when: when.to_owned() });
        }
        let listing = git(&path, &["for-each-ref", "--sort=-creatordate", "--count=40", "--format=%(refname:short)\t%(creatordate:relative)", "refs/tags"]).unwrap_or_default();
        let unstable = |name: &str| ["rc", "alpha", "beta", "snapshot", "dev"].iter().any(|w| name.to_lowercase().contains(w));
        let mut rows = listing.lines().filter_map(|l| l.split_once('\t'));
        let newest = rows.next();
        let stable = newest.filter(|(name, _)| !unstable(name)).or_else(|| rows.find(|(name, _)| !unstable(name)));
        for (name, when) in newest.into_iter().chain(stable.filter(|s| Some(s.0) != newest.map(|n| n.0))) {
            let wait = git(&path, &["rev-list", "--count", &format!("{name}..{default}")]).and_then(|n| n.parse().ok()).unwrap_or(0);
            tags.push(Tag { name: name.to_owned(), when: when.to_owned(), wait, stable: !unstable(name) });
        }
    }
    let fork = if default.is_empty() || default.trim_start_matches("origin/") == branch { String::new() } else { git(&path, &["merge-base", "HEAD", &default]).unwrap_or_default() };
    let remote = git(&path, &["remote", "get-url", "origin"]).unwrap_or_default();
    let forge = if remote.contains("gitlab") { "gitlab" } else if remote.contains("github") { "github" } else { "" };
    Some(RepoState { branch, default: default.trim_start_matches("origin/").to_owned(), dirty, ahead, behind, branches, worktrees, forge: forge.to_owned(), lines, tags, fork })
}

/// 내가 이 레포에 열어 둔 MR·PR. glab이나 gh가 깔려 있고 로그인돼 있을 때만 나온다. 없으면 빈 목록.
/// 돌려주는 값: (브랜치, 제목, 주소, 상태, CI 결과)
#[tauri::command(async)]
pub fn repo_mrs(path: String, forge: String) -> Vec<(String, String, String, String, String)> {
    let cmd = match forge.as_str() {
        "gitlab" => "glab mr list --author=@me -F json 2>/dev/null",
        "github" => "gh pr list --author @me --json title,url,headRefName,state,statusCheckRollup 2>/dev/null",
        _ => return Vec::new(),
    };
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    let Ok(out) = Command::new(shell).args(["-l", "-c", cmd]).current_dir(&path).env("GLAB_NO_PROMPT", "1").output() else { return Vec::new() };
    let Ok(rows) = serde_json::from_slice::<Vec<serde_json::Value>>(&out.stdout) else { return Vec::new() };
    let text = |v: &serde_json::Value, key: &str| v.get(key).and_then(|x| x.as_str()).unwrap_or("").to_owned();
    rows.iter()
        .map(|r| {
            if forge == "gitlab" {
                let ci = r.get("head_pipeline").or_else(|| r.get("pipeline")).map_or(String::new(), |p| text(p, "status"));
                (text(r, "source_branch"), text(r, "title"), text(r, "web_url"), text(r, "state"), ci)
            } else {
                // 검사 여럿 가운데 하나라도 실패면 실패, 도는 것이 있으면 도는 중
                let checks: Vec<String> = r.get("statusCheckRollup").and_then(|c| c.as_array()).map_or(Vec::new(), |list| list.iter().map(|c| text(c, "conclusion")).collect());
                let ci = if checks.iter().any(|c| c == "FAILURE") { "failed" } else if checks.iter().any(|c| c.is_empty()) && !checks.is_empty() { "running" } else if checks.is_empty() { "" } else { "success" };
                (text(r, "headRefName"), text(r, "title"), text(r, "url"), text(r, "state").to_lowercase(), ci.to_owned())
            }
        })
        .collect()
}

/// 커밋 하나의 작성자와 메시지 전체(제목과 본문). 이력에서는 제목만 잘려 보여서 고르면 이것을 위에 편다
#[tauri::command(async)]
pub fn commit_message(path: String, sha: String) -> Option<(String, String)> {
    if sha.is_empty() || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let out = git(&path, &["show", "-s", "--format=%an%x00%B", &sha])?;
    let (author, body) = out.split_once('\0')?;
    Some((author.to_owned(), body.trim().to_owned()))
}

/// 지금 커밋에서 거슬러 올라간 이력. 최근 것부터, 갈라지고 합쳐진 모양을 그릴 수 있게 부모를 전부 준다.
/// 돌려주는 값: (커밋, 부모들(빈칸으로 나눔), 제목, 언제(초), 그 커밋에 붙은 브랜치·태그 이름들)
#[tauri::command(async)]
/// all이면 지금 브랜치만이 아니라 모든 브랜치와 태그의 이력을 200개까지 준다(깃 그래프)
pub fn repo_commits(path: String, all: Option<bool>) -> Vec<(String, String, String, u64, String)> {
    let mut args = vec!["log", "--topo-order", "--format=%H\t%P\t%s\t%ct\t%D"];
    args.extend(if all == Some(true) { ["-n", "200", "--branches", "--tags", "--remotes"].as_slice() } else { ["-n", "60"].as_slice() });
    git(&path, &args)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| {
            let mut cols = line.splitn(5, '\t');
            let sha = cols.next()?.to_owned();
            let parents = cols.next()?.to_owned();
            let subject = cols.next()?.to_owned();
            let when = cols.next().and_then(|n| n.parse().ok()).unwrap_or(0);
            Some((sha, parents, subject, when, cols.next().unwrap_or("").to_owned()))
        })
        .collect()
}

/// 레포의 파일 내용에서 말을 찾는다(대소문자 안 가림, 글자 그대로). git이 무시하는 파일과 글이 아닌 파일은 뺀다.
/// 돌려주는 값: (레포 맨 위부터의 경로, 줄 번호, 그 줄) 200개까지
#[tauri::command(async)]
pub fn repo_grep(root: String, word: String) -> Vec<(String, u32, String)> {
    if word.trim().len() < 2 {
        return Vec::new();
    }
    // 못 찾으면 git이 실패로 끝나니 git()을 쓰지 않고 나온 것만 읽는다
    let out = Command::new("git").args(["-C", &root, "-c", "core.quotepath=false", "grep", "-z", "-n", "-I", "-i", "-F", "--untracked", "-e", word.trim()]).output().map(|o| o.stdout).unwrap_or_default();
    // -z: 파일 이름과 줄 번호 뒤에 NUL이 온다. 이름에 :나 따옴표가 있어도 그대로 읽는다
    String::from_utf8_lossy(&out)
        .lines()
        .filter_map(|l| {
            let mut cols = l.splitn(3, '\0');
            let (file, no, text) = (cols.next()?, cols.next()?.parse().ok()?, cols.next()?);
            Some((file.to_owned(), no, text.trim().chars().take(200).collect()))
        })
        .take(200)
        .collect()
}

/// 깃 그래프에서 고른 커밋으로 하는 일. 실패하면 git이 한 말을 그대로 돌려주고, 하다 만 체리픽·되돌리기는 걷어 낸다.
/// act: `go`(그 브랜치로, 이름이 없으면 그 커밋으로 떨어져서 옮긴다) · `branch`(그 커밋에서 새 브랜치를 따서 옮긴다) ·
/// `pick`(지금 브랜치에 그 커밋을 가져온다) · `revert`(그 커밋을 되돌리는 커밋을 만든다).
/// 작업 폴더의 변경을 덮어쓰는 일은 git이 거절한다
#[tauri::command(async)]
pub fn repo_act(path: String, act: String, sha: String, name: Option<String>) -> Result<String, String> {
    if sha.len() < 7 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(say("커밋을 알 수 없다", "Unknown commit"));
    }
    let name = name.unwrap_or_default();
    if !name.is_empty() && (name.starts_with('-') || git(&path, &["check-ref-format", "--branch", &name]).is_none()) {
        return Err(say(&format!("쓸 수 없는 브랜치 이름: {name}"), &format!("Branch name not allowed: {name}")));
    }
    let run = |args: &[&str]| -> Result<String, String> {
        let out = Command::new("git").arg("-C").arg(&path).args(args).output().map_err(|e| e.to_string())?;
        let said = |b: &[u8]| String::from_utf8_lossy(b).trim().to_owned();
        if out.status.success() { Ok(said(&out.stdout)) } else { Err(said(&out.stderr)) }
    };
    // 하던 체리픽·되돌리기가 있으면 손대지 않는다. 여기서 실패해 걷어 내면 그 하던 일까지 날아간다
    if matches!(act.as_str(), "pick" | "revert") && ["CHERRY_PICK_HEAD", "REVERT_HEAD"].iter().any(|head| git(&path, &["rev-parse", "-q", "--verify", head]).is_some()) {
        return Err(say("하던 체리픽이나 되돌리기가 있다. 그것부터 끝낸다", "A cherry-pick or revert is already in progress. Finish it first"));
    }
    // 이름이 그 커밋을 가리키는 내 브랜치일 때만 브랜치로 옮긴다. 원격에만 있거나 다른 커밋에 있는 이름이면 그 커밋으로 떨어져서 옮긴다
    let local = !name.is_empty() && git(&path, &["rev-parse", "-q", "--verify", &format!("refs/heads/{name}")]).is_some_and(|at| at.starts_with(&sha));
    match act.as_str() {
        "go" if !local => run(&["switch", "--detach", &sha]),
        "go" => run(&["switch", &name]),
        "branch" if !name.is_empty() => run(&["switch", "-c", &name, &sha]),
        "pick" => run(&["cherry-pick", &sha]).inspect_err(|_| drop(run(&["cherry-pick", "--abort"]))),
        "revert" => run(&["revert", "--no-edit", &sha]).inspect_err(|_| drop(run(&["revert", "--abort"]))),
        _ => Err(say("모르는 일이다", "Unknown action")),
    }
}

#[cfg(test)]
mod act_tests {
    use super::*;

    #[test]
    fn graph_actions_move_pick_and_clean_up_after_a_conflict() {
        let dir = std::env::temp_dir().join(format!("julgi-act-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.to_string_lossy().into_owned();
        let sh = |args: &[&str]| {
            let out = Command::new("git").current_dir(&dir).args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).output().unwrap();
            assert!(out.status.success(), "{args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).trim().to_owned()
        };
        sh(&["init", "-q", "-b", "main"]);
        sh(&["config", "user.name", "t"]);
        sh(&["config", "user.email", "t@t"]);
        std::fs::write(dir.join("a"), "one\n").unwrap();
        sh(&["add", "."]);
        sh(&["commit", "-qm", "one"]);
        let one = sh(&["rev-parse", "HEAD"]);
        // 그 커밋에서 브랜치를 따서 옮긴다
        repo_act(path.clone(), "branch".into(), one.clone(), Some("side".into())).unwrap();
        assert_eq!(sh(&["branch", "--show-current"]), "side");
        std::fs::write(dir.join("b"), "side\n").unwrap();
        sh(&["add", "."]);
        sh(&["commit", "-qm", "side"]);
        let side = sh(&["rev-parse", "HEAD"]);
        std::fs::write(dir.join("a"), "side a\n").unwrap();
        sh(&["commit", "-qam", "clash"]);
        let clash = sh(&["rev-parse", "HEAD"]);
        // 그 커밋에 있지 않은 이름으로는 브랜치를 옮기지 않고 커밋으로 간다
        repo_act(path.clone(), "go".into(), one.clone(), Some("side".into())).unwrap();
        assert_eq!(sh(&["branch", "--show-current"]), "");
        // 이름으로 돌아가고, 다른 브랜치의 커밋을 가져온다
        repo_act(path.clone(), "go".into(), one.clone(), Some("main".into())).unwrap();
        assert_eq!(sh(&["branch", "--show-current"]), "main");
        repo_act(path.clone(), "pick".into(), side.clone(), None).unwrap();
        assert!(dir.join("b").exists());
        // 부딪히는 커밋은 오류를 내고, 하다 만 체리픽을 남기지 않는다
        std::fs::write(dir.join("a"), "main a\n").unwrap();
        sh(&["commit", "-qam", "main a"]);
        assert!(repo_act(path.clone(), "pick".into(), clash.clone(), None).is_err());
        assert_eq!(sh(&["status", "--porcelain"]), "");
        assert!(!dir.join(".git/CHERRY_PICK_HEAD").exists());
        // 손으로 하던 체리픽이 있으면 새 일을 거절하고 그 하던 것을 그대로 둔다
        let _ = Command::new("git").current_dir(&dir).args(["cherry-pick", &clash]).output();
        assert!(dir.join(".git/CHERRY_PICK_HEAD").exists());
        assert!(repo_act(path.clone(), "revert".into(), side.clone(), None).is_err());
        assert!(dir.join(".git/CHERRY_PICK_HEAD").exists());
        sh(&["cherry-pick", "--abort"]);
        // 되돌리는 커밋을 만든다
        repo_act(path.clone(), "revert".into(), side, None).unwrap();
        assert!(!dir.join("b").exists());
        // 이름 없이 가면 그 커밋으로 떨어져서 옮긴다. 이상한 이름과 커밋은 받지 않는다
        repo_act(path.clone(), "go".into(), one.clone(), None).unwrap();
        assert_eq!(sh(&["branch", "--show-current"]), "");
        assert!(repo_act(path.clone(), "branch".into(), one.clone(), Some("--force".into())).is_err());
        assert!(repo_act(path.clone(), "go".into(), "HEAD; rm".into(), None).is_err());
        assert!(repo_act(path, "branch".into(), one, None).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}

#[cfg(test)]
mod moved_tests {
    use super::*;

    fn sh(dir: &std::path::Path, args: &[&str]) -> String {
        let out = Command::new("git").current_dir(dir).args(args).env("GIT_AUTHOR_NAME", "t").env("GIT_AUTHOR_EMAIL", "t@t").env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@t").output().unwrap();
        String::from_utf8_lossy(&out.stdout).trim().to_owned()
    }

    /// 세션이 같은 브랜치에서 커밋한 것은 "옮겨 감"이 아니고, 밖에서 들어온 커밋(브랜치 바꿈, 옛 커밋 합침)은 "옮겨 감"이다
    #[test]
    fn tells_foreign_history_from_session_commits() {
        let dir = std::env::temp_dir().join(format!("julgi-moved-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.to_string_lossy().into_owned();
        sh(&dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("f"), "a\n").unwrap();
        sh(&dir, &["add", "f"]);
        sh(&dir, &["commit", "-qm", "A", "--date", "2020-01-01T00:00:00"]);
        // 다른 브랜치에 옛 커밋 하나 (세션이 시작하기 전에 만들어진 것)
        sh(&dir, &["checkout", "-q", "-b", "other"]);
        std::fs::write(dir.join("g"), "o\n").unwrap();
        sh(&dir, &["add", "g"]);
        let old = Command::new("git").current_dir(&dir).args(["commit", "-qm", "O"]).env("GIT_AUTHOR_NAME", "t").env("GIT_AUTHOR_EMAIL", "t@t").env("GIT_COMMITTER_NAME", "t").env("GIT_COMMITTER_EMAIL", "t@t").env("GIT_COMMITTER_DATE", "2020-01-02T00:00:00").status().unwrap();
        assert!(old.success());
        sh(&dir, &["checkout", "-q", "main"]);
        // 세션이 일을 시작한다: 고치던 중의 상태를 찍는다
        let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64 - 5;
        std::fs::write(dir.join("f"), "a\nb\n").unwrap();
        let from = sh(&dir, &["stash", "create"]);
        assert!(from.len() >= 7);
        assert!(!repo_moved(path.clone(), from.clone(), since), "고치기만 했으면 옮겨 간 것이 아니다");
        sh(&dir, &["commit", "-qam", "B"]);
        assert!(!repo_moved(path.clone(), from.clone(), since), "세션이 같은 브랜치에 커밋한 것은 옮겨 간 것이 아니다");
        // 밖에서 옛 커밋을 합친다 (pull·merge)
        sh(&dir, &["merge", "-q", "--no-edit", "other"]);
        assert!(repo_moved(path.clone(), from.clone(), since), "세션이 시작하기 전의 커밋이 들어왔으면 옮겨 간 것이다");
        // 아예 다른 브랜치로 바꾼다
        sh(&dir, &["checkout", "-q", "other"]);
        assert!(repo_moved(path.clone(), from.clone(), since), "다른 브랜치로 바꿨으면 옮겨 간 것이다");
        assert!(!repo_moved(path, "zzz".into(), since), "이상한 이름은 판단하지 않는다");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

/// 폴더 탐색: 그 경로가 든 레포(없으면 그 폴더)의 파일 목록. 돌려주는 값은 (맨 위 폴더, 그 아래 파일들의 상대 경로).
/// git 레포면 git이 아는 파일과 무시하지 않는 새 파일만 준다(node_modules 같은 것이 빠진다). 5000개까지
#[tauri::command(async)]
pub fn dir_tree(path: String) -> Option<(String, Vec<String>)> {
    let start = std::path::Path::new(&path);
    let dir = if start.is_dir() { start.to_path_buf() } else { start.parent()?.to_path_buf() };
    let dir_text = dir.to_string_lossy().into_owned();
    if let Some(top) = git(&dir_text, &["rev-parse", "--show-toplevel"]).filter(|t| !t.is_empty()) {
        let files = git(&top, &["-c", "core.quotepath=false", "ls-files", "-co", "--exclude-standard"])?;
        let mut list: Vec<String> = files.lines().filter(|l| !l.is_empty()).take(5000).map(str::to_owned).collect();
        list.sort();
        return Some((top, list));
    }
    // git 레포가 아니면 그 폴더 아래를 세 단계까지만 훑는다. 점으로 시작하는 것은 뺀다
    fn walk(root: &std::path::Path, at: &std::path::Path, depth: u8, out: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(at) else { return };
        for entry in entries.flatten() {
            let (path, name) = (entry.path(), entry.file_name().to_string_lossy().into_owned());
            if name.starts_with('.') || out.len() >= 5000 {
                continue;
            }
            if path.is_dir() {
                if depth < 3 {
                    walk(root, &path, depth + 1, out);
                }
            } else if let Ok(rel) = path.strip_prefix(root) {
                out.push(rel.to_string_lossy().into_owned());
            }
        }
    }
    let mut list = Vec::new();
    walk(&dir, &dir, 0, &mut list);
    list.sort();
    Some((dir_text, list))
}

/// 편집한 글을 파일에 쓴다. 이미 있는 보통 파일만, 2MB까지. 옆에 임시 파일로 쓴 뒤 바꿔치기해서 쓰다 끊겨도 원래 파일이 깨지지 않는다.
/// 그사이 다른 것이 파일을 바꿨으면(읽을 때의 글 was와 다르면) 덮어쓰지 않고 오류를 낸다
#[tauri::command(async)]
pub fn file_write(path: String, text: String, was: String) -> Result<(), String> {
    let file = std::path::Path::new(&path);
    let meta = std::fs::symlink_metadata(file).map_err(|e| e.to_string())?;
    if !meta.is_file() || text.len() > 2_000_000 {
        return Err(say("쓸 수 없는 파일이다", "This file cannot be written"));
    }
    if std::fs::read_to_string(file).map_err(|e| e.to_string())? != was {
        return Err(say("그사이 파일이 바뀌었다. 다시 열어서 고친다", "The file changed meanwhile. Open it again and redo the edit"));
    }
    let tmp = file.with_extension(format!("{}.julgi-tmp", file.extension().and_then(|e| e.to_str()).unwrap_or("")));
    std::fs::write(&tmp, &text).map_err(|e| e.to_string())?;
    let _ = std::fs::set_permissions(&tmp, meta.permissions());
    std::fs::rename(&tmp, file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// 폴더 창에서 새 파일을 만든다. root 아래의 상대 경로만 받고(위로 올라가는 ..과 절대 경로는 안 받는다), 이미 있으면 만들지 않는다.
/// 중간 폴더가 없으면 같이 만든다. 돌려주는 값은 만든 파일의 경로
#[tauri::command(async)]
pub fn file_create(root: String, rel: String) -> Result<String, String> {
    let path = inside(&root, &rel)?;
    if path.exists() {
        return Err(say("이미 있는 파일이다", "The file already exists"));
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// ~/.ssh/config에 적어 둔 서버 이름들. ⌘K의 "ssh"가 고를 것을 보여 준다
#[tauri::command(async)]
pub fn ssh_hosts() -> Vec<String> {
    let path = std::path::Path::new(&std::env::var("HOME").unwrap_or_default()).join(".ssh/config");
    hosts_in(&std::fs::read_to_string(path).unwrap_or_default())
}

/// `Host a b` 줄의 이름들. 여럿을 가리키는 무늬(*, ?, !)는 서버 하나가 아니라서 뺀다
fn hosts_in(config: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for line in config.lines() {
        let mut words = line.split(|c: char| c.is_whitespace() || c == '=').filter(|w| !w.is_empty());
        if words.next().is_some_and(|w| w.eq_ignore_ascii_case("host")) {
            for name in words.filter(|w| w.chars().all(|c| c.is_ascii_alphanumeric() || "._-@".contains(c))) {
                if !out.iter().any(|o| o == name) {
                    out.push(name.to_owned());
                }
            }
        }
    }
    out
}

/// root 아래의 상대 경로를 진짜 경로로. 위로 올라가는 ..과 절대 경로는 안 받는다
fn inside(root: &str, rel: &str) -> Result<std::path::PathBuf, String> {
    let rel = rel.trim();
    let bad = rel.is_empty() || rel.starts_with('/') || rel.ends_with('/') || rel.split('/').any(|part| part.is_empty() || part == "." || part == "..");
    if bad || !std::path::Path::new(root).is_dir() {
        return Err(say("쓸 수 없는 경로다", "This path cannot be used"));
    }
    Ok(std::path::Path::new(root).join(rel))
}

/// 폴더 창에서 파일의 이름을 바꾸거나 옮긴다. 둘 다 root 아래의 상대 경로다. 옮길 자리에 이미 있으면 안 한다
#[tauri::command(async)]
pub fn file_move(root: String, from: String, to: String) -> Result<String, String> {
    let (old, new) = (inside(&root, &from)?, inside(&root, &to)?);
    if !old.is_file() {
        return Err(say("파일이 없다", "No such file"));
    }
    if new.exists() {
        return Err(say("이미 있는 파일이다", "The file already exists"));
    }
    if let Some(dir) = new.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&old, &new).map_err(|e| e.to_string())?;
    Ok(new.to_string_lossy().into_owned())
}

/// 폴더 창에서 파일을 휴지통으로 보낸다. 지우지 않으니 Finder의 휴지통에서 되찾을 수 있다. 돌려주는 값은 휴지통 안의 경로
/// ponytail: 같은 디스크 안에서 옮기기만 한다. 다른 디스크의 파일은 오류가 난다(그때는 Finder에서 지운다)
#[tauri::command(async)]
pub fn file_trash(root: String, rel: String) -> Result<String, String> {
    trash_into(&std::path::Path::new(&std::env::var("HOME").unwrap_or_default()).join(".Trash"), &root, &rel)
}

fn trash_into(bin: &std::path::Path, root: &str, rel: &str) -> Result<String, String> {
    let path = inside(root, rel)?;
    if !path.is_file() {
        return Err(say("파일이 없다", "No such file"));
    }
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut to = bin.join(&name);
    if to.exists() {
        // 휴지통에 같은 이름이 있으면 덮지 않고 시각을 붙인다
        let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
        to = bin.join(format!("{ms} {name}"));
    }
    std::fs::rename(&path, &to).map_err(|e| e.to_string())?;
    Ok(to.to_string_lossy().into_owned())
}

#[cfg(test)]
mod files_tests {
    use super::*;

    #[test]
    fn lists_a_repo_without_ignored_files_and_writes_only_when_unchanged() {
        let dir = std::env::temp_dir().join(format!("julgi-files-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules/x")).unwrap();
        let path = dir.to_string_lossy().into_owned();
        assert!(Command::new("git").args(["-C", &path, "init", "-q"]).output().unwrap().status.success());
        std::fs::write(dir.join(".gitignore"), "node_modules\n").unwrap();
        std::fs::write(dir.join("src/a.ts"), "one\n").unwrap();
        std::fs::write(dir.join("node_modules/x/index.js"), "x").unwrap();
        // 내용에서 찾는다: 대소문자를 안 가리고, 무시하는 폴더는 빼고, 커밋 안 한 파일도 본다
        assert_eq!(repo_grep(path.clone(), "ONE".into()), vec![("src/a.ts".to_owned(), 1, "one".to_owned())]);
        // 이름에 :가 있는 파일도 제 이름과 줄로 나온다
        std::fs::write(dir.join("b:2.txt"), "zzcolon\n").unwrap();
        assert_eq!(repo_grep(path.clone(), "zzcolon".into()), vec![("b:2.txt".to_owned(), 1, "zzcolon".to_owned())]);
        std::fs::remove_file(dir.join("b:2.txt")).unwrap();
        assert!(repo_grep(path.clone(), "x".into()).is_empty());
        // 레포 안의 파일에서 불러도 레포 맨 위부터, 무시하는 것은 빼고 준다
        let (top, files) = dir_tree(dir.join("src/a.ts").to_string_lossy().into_owned()).unwrap();
        assert!(std::path::Path::new(&top).ends_with(dir.file_name().unwrap()));
        assert_eq!(files, [".gitignore", "src/a.ts"]);

        let file = dir.join("src/a.ts").to_string_lossy().into_owned();
        file_write(file.clone(), "two\n".into(), "one\n".into()).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "two\n");
        // 그사이 바뀐 파일은 덮어쓰지 않는다. 없는 파일과 폴더도 안 쓴다
        assert!(file_write(file.clone(), "three\n".into(), "one\n".into()).is_err());
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "two\n");
        assert!(file_write(dir.join("src/none.ts").to_string_lossy().into_owned(), "x".into(), "".into()).is_err());
        assert!(file_write(dir.join("src").to_string_lossy().into_owned(), "x".into(), "".into()).is_err());
        assert!(!dir.join("src/a.ts.julgi-tmp").exists());
        // 새 파일: 중간 폴더까지 만들고, 이미 있거나 레포 밖으로 나가는 경로는 안 받는다
        let made = file_create(path.clone(), "src/new/b.ts".into()).unwrap();
        assert!(std::path::Path::new(&made).is_file());
        assert!(file_create(path.clone(), "src/new/b.ts".into()).is_err());
        for bad in ["../out.ts", "/tmp/x", "src//x", "src/", ""] {
            assert!(file_create(path.clone(), bad.into()).is_err(), "{bad}");
        }
        assert_eq!(hosts_in("# 주석\nHost dev  build-1\n  HostName 10.0.0.2\nhost=stage\nHost *\nHost !x *.corp\nHost dev\n"), ["dev", "build-1", "stage"]);
        // 이름 바꾸기: 있는 자리로는 안 옮기고 레포 밖으로도 안 나간다
        let moved = file_move(path.clone(), "src/new/b.ts".into(), "src/moved/c.ts".into()).unwrap();
        assert!(std::path::Path::new(&moved).is_file() && !dir.join("src/new/b.ts").exists());
        assert!(file_move(path.clone(), "src/moved/c.ts".into(), "src/a.ts".into()).is_err());
        assert!(file_move(path.clone(), "src/moved/c.ts".into(), "../c.ts".into()).is_err());
        assert!(file_move(path.clone(), "src/none.ts".into(), "src/x.ts".into()).is_err());
        // 휴지통: 지우지 않고 옮긴다. 같은 이름이 있어도 덮지 않는다
        let bin = dir.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("c.ts"), "older").unwrap();
        let gone = trash_into(&bin, &path, "src/moved/c.ts").unwrap();
        assert!(!dir.join("src/moved/c.ts").exists() && std::path::Path::new(&gone).is_file());
        assert_eq!(std::fs::read_to_string(bin.join("c.ts")).unwrap(), "older");
        assert!(trash_into(&bin, &path, "../x").is_err() && trash_into(&bin, &path, "src").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod undo_tests {
    use super::*;

    /// 답 하나만 되돌리고 그 뒤의 변경은 남긴다. 같은 자리가 또 바뀌었으면 건드리지 않는다. 되돌리기 전 상태로 되살릴 수 있다
    #[test]
    fn undoes_one_reply_and_keeps_later_changes() {
        let dir = std::env::temp_dir().join(format!("julgi-undo-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.to_string_lossy().into_owned();
        let run = |args: &[&str]| assert!(Command::new("git").arg("-C").arg(&path).args(args).output().unwrap().status.success(), "{args:?}");
        let write = |name: &str, text: &str| std::fs::write(dir.join(name), text).unwrap();
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();
        run(&["init", "-q"]);
        run(&["config", "user.email", "t@example.com"]);
        run(&["config", "user.name", "t"]);
        write("a.txt", "one\ntwo\nthree\n");
        write("b.txt", "keep\n");
        run(&["add", "."]);
        run(&["commit", "-qm", "base"]);
        let start = repo_snapshot(path.clone(), "t-0".into()).unwrap();
        // 첫 답: a의 둘째 줄을 고친다
        write("a.txt", "one\nTWO\nthree\n");
        let first = repo_snapshot(path.clone(), "t-1".into()).unwrap();
        // 둘째 답: b를 고친다
        write("b.txt", "keep\nmore\n");
        let second = repo_snapshot(path.clone(), "t-2".into()).unwrap();

        // 첫 답만 되돌린다: a는 돌아가고 b의 뒤 변경은 남는다
        let before = repo_undo(path.clone(), start.clone(), first.clone()).unwrap();
        assert_eq!(read("a.txt"), "one\ntwo\nthree\n");
        assert_eq!(read("b.txt"), "keep\nmore\n");
        // 되돌리기 전으로 되살린다
        run(&["checkout", "-q", "--", "."]);
        run(&["stash", "apply", "-q", &before]);
        assert_eq!(read("a.txt"), "one\nTWO\nthree\n");

        // 하위 폴더에서 불러도 그 폴더 밖의 파일까지 되돌린다
        run(&["checkout", "-q", "--", "."]);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        write("sub/c.txt", "c\n");
        run(&["add", "."]);
        run(&["commit", "-qm", "sub"]);
        let s0 = repo_snapshot(path.clone(), "t-3".into()).unwrap();
        write("a.txt", "one\nROOT\nthree\n");
        write("sub/c.txt", "C\n");
        let s1 = repo_snapshot(path.clone(), "t-4".into()).unwrap();
        repo_undo(dir.join("sub").to_string_lossy().into_owned(), s0, s1).unwrap();
        assert_eq!(read("a.txt"), "one\ntwo\nthree\n");
        assert_eq!(read("sub/c.txt"), "c\n");
        write("a.txt", "one\nTWO\nthree\n");

        // 같은 줄이 그 뒤에 또 바뀌었으면 첫 답만 되돌릴 수 없고, 아무것도 안 바뀐다
        write("a.txt", "one\nTWO again\nthree\n");
        assert!(repo_undo(path.clone(), start.clone(), first).is_err());
        assert_eq!(read("a.txt"), "one\nTWO again\nthree\n");
        // 바뀐 것이 없는 범위와 이상한 값은 받지 않는다
        assert!(repo_undo(path.clone(), second.clone(), second).is_err());
        assert!(repo_undo(path.clone(), "HEAD; rm".into(), start).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
