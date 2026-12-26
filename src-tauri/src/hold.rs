//! 터미널을 앱이 아니라 작은 프로세스(지킴이)가 쥐고 있게 한다. 앱이 죽거나 새 빌드로 바뀌어도
//! 지킴이와 그 안의 세션은 계속 돌고, 앱이 다시 켜지면 소켓으로 다시 붙어 그동안의 화면을 돌려받는다.
//!
//! 지킴이는 이 실행 파일을 `--hold`로 띄운 것이다. 터미널 하나에 지킴이 하나.
//! 소켓은 `~/.julgi/hold/<이름>.<지킴이 pid>.sock`. 이름은 세션 ID이고, 세션이 아닌 터미널(셸)은 "sh"다.
//! 같은 줄기(`<이름>.<pid>`)가 훅이 상태를 적는 파일 이름(JULGI_TERM)이기도 하다.
//! ponytail: 소켓 경로는 macOS에서 104바이트까지다. 홈 폴더 경로가 아주 길면 지킴이가 뜨지 못한다. 그런 일이 생기면 소켓을 /tmp 아래로 옮긴다
//!
//! 주고받는 것: 붙으면 지킴이가 `JULGI-HOLD 1 <자식 pid>\n`을 보내고, 이어서 지난 화면, 그 뒤로는 터미널 출력을 그대로 보낸다.
//! 이미 다른 앱이 붙어 있으면 `BUSY\n`만 보내고 끊는다. 앱이 보내는 것은 [종류 1바이트][길이 u32 LE][내용]:
//! i 입력, r 크기(cols u16 LE, rows u16 LE), k 끝내기.

use std::{
    collections::VecDeque,
    io::{Read, Write},
    net::Shutdown,
    os::unix::net::{UnixListener, UnixStream},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

use portable_pty::{native_pty_system, CommandBuilder, PtySize};

/// 다시 붙을 때 돌려줄 지난 화면의 크기
const KEEP: usize = 1 << 20;
const HELLO: &str = "JULGI-HOLD 1";
/// 세션이 아닌 터미널의 이름. 다시 붙지 않는다
pub const SHELL: &str = "sh";

fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

pub fn dir() -> PathBuf {
    crate::data_dir().join("hold")
}

struct Shared {
    past: VecDeque<u8>,
    /// 앞이 잘려 나갔다. 돌려줄 때 첫 줄바꿈까지는 버린다(잘린 줄이나 깨진 이스케이프)
    cut: bool,
    client: Option<UnixStream>,
    /// 몇 번째로 붙은 앱인가. 끊긴 앱의 뒷정리가 새로 붙은 앱을 떼지 않게 한다
    turn: u64,
    /// 지금 켜져 있는 터미널 모드. 지난 화면의 앞이 잘렸으면 다시 붙는 앱에 이것부터 보낸다
    modes: Modes,
}

/// 터미널 안의 프로그램이 켜 둔 모드(여러 줄 붙여넣기, 마우스, 키 입력 방식 등)를 출력에서 읽어 기억한다.
/// 프로그램은 대개 시작할 때 한 번만 켜므로, 지난 화면의 앞이 잘리면 다시 붙은 화면은 그 모드를 모른다
#[derive(Default)]
struct Modes {
    /// `ESC [ ? n h`로 켜진 것들
    set: std::collections::BTreeSet<u32>,
    /// `ESC [ > n u`로 쌓인 키 입력 방식
    keys: Vec<u32>,
    /// 읽다 만 제어열. 출력은 아무 데서나 끊겨 온다
    seq: Option<Vec<u8>>,
}

impl Modes {
    fn feed(&mut self, bytes: &[u8]) {
        for &b in bytes {
            match self.seq.take() {
                None => self.seq = (b == 0x1b).then(Vec::new),
                Some(seq) if seq.is_empty() => self.seq = if b == b'[' { Some(vec![b]) } else { (b == 0x1b).then(Vec::new) },
                Some(seq) if (0x40..=0x7e).contains(&b) => self.done(&seq[1..], b),
                Some(mut seq) if seq.len() <= 32 => {
                    seq.push(b);
                    self.seq = Some(seq);
                }
                Some(_) => {}
            }
        }
    }
    fn done(&mut self, body: &[u8], end: u8) {
        let Some((kind, rest)) = body.split_first() else { return };
        let nums: Vec<u32> = String::from_utf8_lossy(rest).split(';').filter_map(|n| n.parse().ok()).collect();
        match (kind, end) {
            (b'?', b'h') => self.set.extend(nums),
            (b'?', b'l') => self.set.retain(|n| !nums.contains(n)),
            (b'>', b'u') if self.keys.len() < 16 => self.keys.push(nums.first().copied().unwrap_or(0)),
            (b'<', b'u') => self.keys.truncate(self.keys.len().saturating_sub(nums.first().copied().unwrap_or(1).max(1) as usize)),
            _ => {}
        }
    }
    fn replay(&self) -> Vec<u8> {
        let set = self.set.iter().map(|n| format!("\x1b[?{n}h"));
        set.chain(self.keys.iter().map(|n| format!("\x1b[>{n}u"))).collect::<String>().into_bytes()
    }
}

/// 지킴이의 몸통: 터미널을 띄우고, 소켓으로 붙는 앱 하나와 이어 준다. 안의 프로그램이 끝나면 돌아온다
/// lone이면(셸) 붙어 있던 앱이 떨어질 때 같이 끝난다. 다시 붙을 일이 없어서 남겨 두면 주인 없는 셸만 쌓인다
pub fn serve(sock: &Path, cols: u16, rows: u16, cwd: &str, argv: &[String], term: Option<&str>, lone: bool) -> Result<(), String> {
    let pair = native_pty_system().openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(err)?;
    let mut cmd = CommandBuilder::new(&argv[0]);
    cmd.args(&argv[1..]);
    cmd.cwd(cwd);
    if let Some(term) = term {
        cmd.env("JULGI_TERM", term);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(err)?;
    drop(pair.slave);
    let pid = child.process_id().unwrap_or(0);
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let writer = Arc::new(Mutex::new(pair.master.take_writer().map_err(err)?));
    let master = Arc::new(Mutex::new(pair.master));
    let killer = Arc::new(Mutex::new(child.clone_killer()));
    let shared = Arc::new(Mutex::new(Shared { past: VecDeque::new(), cut: false, client: None, turn: 0, modes: Modes::default() }));

    let _ = std::fs::remove_file(sock);
    let listener = UnixListener::bind(sock).map_err(err)?;
    {
        let shared = shared.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut sh = shared.lock().unwrap();
                if sh.client.is_some() {
                    let _ = stream.write_all(b"BUSY\n");
                    continue;
                }
                // 앱이 멎어 읽지 않으면 터미널까지 멎는다. 오래 안 읽는 앱은 뗀다
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                let (a, b) = sh.past.as_slices();
                let skip = if sh.cut { a.iter().position(|c| *c == b'\n').map_or(0, |i| i + 1) } else { 0 };
                let modes = if sh.cut { sh.modes.replay() } else { Vec::new() };
                let sent = stream.write_all(format!("{HELLO} {pid}\n").as_bytes()).and_then(|_| stream.write_all(&modes)).and_then(|_| stream.write_all(&a[skip..])).and_then(|_| stream.write_all(b));
                let Ok(mut input) = sent.and_then(|_| stream.try_clone()) else { continue };
                sh.turn += 1;
                let turn = sh.turn;
                sh.client = Some(stream);
                drop(sh);
                let (shared, writer, master, killer) = (shared.clone(), writer.clone(), master.clone(), killer.clone());
                thread::spawn(move || {
                    let mut head = [0u8; 5];
                    while input.read_exact(&mut head).is_ok() {
                        let len = u32::from_le_bytes([head[1], head[2], head[3], head[4]]) as usize;
                        if len > KEEP {
                            break;
                        }
                        let mut body = vec![0u8; len];
                        if input.read_exact(&mut body).is_err() {
                            break;
                        }
                        match head[0] {
                            b'i' => {
                                let mut w = writer.lock().unwrap();
                                let _ = w.write_all(&body).and_then(|_| w.flush());
                            }
                            b'r' if len == 4 => {
                                let size = PtySize { cols: u16::from_le_bytes([body[0], body[1]]), rows: u16::from_le_bytes([body[2], body[3]]), pixel_width: 0, pixel_height: 0 };
                                let _ = master.lock().unwrap().resize(size);
                            }
                            b'k' => {
                                let _ = killer.lock().unwrap().kill();
                            }
                            _ => break,
                        }
                    }
                    let mut sh = shared.lock().unwrap();
                    if sh.turn == turn {
                        sh.client = None;
                    }
                    if lone {
                        let _ = killer.lock().unwrap().kill();
                    }
                });
            }
        });
    }

    let mut buf = [0u8; 16384];
    loop {
        match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let mut sh = shared.lock().unwrap();
                sh.past.extend(&buf[..n]);
                sh.modes.feed(&buf[..n]);
                if sh.past.len() > KEEP {
                    let over = sh.past.len() - KEEP;
                    sh.past.drain(..over);
                    sh.cut = true;
                }
                if sh.client.as_mut().is_some_and(|c| c.write_all(&buf[..n]).is_err()) {
                    // 입력을 읽는 쪽도 같은 소켓을 쥐고 있다. 닫아야 앱이 끊긴 것을 안다
                    if let Some(c) = sh.client.take() {
                        let _ = c.shutdown(Shutdown::Both);
                    }
                }
            }
        }
    }
    let _ = child.wait();
    let _ = std::fs::remove_file(sock);
    // 붙어 있던 앱이 끝난 것을 알게 끊는다
    if let Some(client) = shared.lock().unwrap().client.take() {
        let _ = client.shutdown(Shutdown::Both);
    }
    Ok(())
}

/// `julgi --hold <이름> <cols> <rows> <cwd> <프로그램> <인자…>`로 뜬 지킴이. 끝나면 프로세스도 끝낸다
pub fn main(args: &[String]) -> ! {
    let code = (|| {
        let [name, cols, rows, cwd, argv @ ..] = args else { return 2 };
        if argv.is_empty() || std::fs::create_dir_all(dir()).is_err() {
            return 2;
        }
        let stem = format!("{name}.{}", std::process::id());
        let sock = dir().join(format!("{stem}.sock"));
        match serve(&sock, cols.parse().unwrap_or(80), rows.parse().unwrap_or(24), cwd, argv, Some(&stem), name == SHELL) {
            Ok(()) => 0,
            Err(_) => 1,
        }
    })();
    std::process::exit(code)
}

/// 지킴이를 띄우고 그 소켓이 열릴 때까지 기다린다. envs는 앱의 환경 위에 덮어쓸 것, strip은 지울 것
pub fn start(name: &str, cols: u16, rows: u16, cwd: &str, argv: &[String], envs: &[(&str, String)], strip: &[String]) -> Result<PathBuf, String> {
    start_from(&std::env::current_exe().map_err(err)?, name, cols, rows, cwd, argv, envs, strip)
}

/// start와 같되 지킴이로 띄울 실행 파일을 받는다(시험에서 쓴다)
#[allow(clippy::too_many_arguments)]
pub fn start_from(exe: &Path, name: &str, cols: u16, rows: u16, cwd: &str, argv: &[String], envs: &[(&str, String)], strip: &[String]) -> Result<PathBuf, String> {
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(exe);
    cmd.arg("--hold").arg(name).arg(cols.to_string()).arg(rows.to_string()).arg(cwd).args(argv);
    for (key, value) in envs {
        cmd.env(key, value);
    }
    for key in strip {
        cmd.env_remove(key);
    }
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // 앱과 다른 세션에 둔다. 앱이 죽을 때 같이 죽지 않게
    // SAFETY: fork와 exec 사이에 setsid만 부른다(async-signal-safe)
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(err)?;
    let sock = dir().join(format!("{name}.{}.sock", child.id()));
    for _ in 0..250 {
        if sock.exists() {
            // 지킴이가 끝나면 거둬 준다(좀비로 남지 않게)
            thread::spawn(move || child.wait());
            return Ok(sock);
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("hold exited: {status}"));
        }
        thread::sleep(Duration::from_millis(20));
    }
    let _ = child.kill();
    Err("hold did not start".into())
}

/// 지킴이에 붙은 줄. 앱 쪽에서 쥔다
pub struct Link {
    stream: UnixStream,
    /// 터미널 안에서 맨 처음 뜬 프로세스
    pub pid: u32,
    /// 훅이 상태를 적는 파일 이름
    pub stem: String,
}

impl Link {
    fn frame(&mut self, kind: u8, body: &[u8]) -> std::io::Result<()> {
        let mut out = Vec::with_capacity(5 + body.len());
        out.push(kind);
        out.extend((body.len() as u32).to_le_bytes());
        out.extend(body);
        self.stream.write_all(&out)
    }
    pub fn write(&mut self, data: &[u8]) -> std::io::Result<()> {
        // 한 번에 보낼 수 있는 크기(KEEP)를 넘는 붙여넣기는 나눠 보낸다
        data.chunks(KEEP / 2).try_for_each(|part| self.frame(b'i', part))
    }
    pub fn resize(&mut self, cols: u16, rows: u16) -> std::io::Result<()> {
        self.frame(b'r', &[cols.to_le_bytes(), rows.to_le_bytes()].concat())
    }
    pub fn kill(&mut self) {
        let _ = self.frame(b'k', &[]);
    }
}

/// 소켓에 붙는다. 돌려주는 두 번째 것은 터미널 출력을 읽을 쪽(지난 화면부터 나온다). 다른 앱이 붙어 있으면 Err("BUSY")
pub fn attach(sock: &Path) -> Result<(Link, UnixStream), String> {
    let mut stream = UnixStream::connect(sock).map_err(err)?;
    // 멎은 지킴이 때문에 앱이 서지 않게: 첫 줄은 3초 안에 와야 하고, 보내는 것은 5초 넘게 막히면 오류다
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    while line.len() < 64 && stream.read_exact(&mut byte).is_ok() && byte[0] != b'\n' {
        line.push(byte[0]);
    }
    let line = String::from_utf8_lossy(&line).into_owned();
    if line == "BUSY" {
        return Err("BUSY".into());
    }
    let pid = line.strip_prefix(HELLO).and_then(|rest| rest.trim().parse().ok()).ok_or("not a hold socket")?;
    let stem = sock.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let _ = stream.set_read_timeout(None);
    let reader = stream.try_clone().map_err(err)?;
    Ok((Link { stream, pid, stem }, reader))
}

/// 살아 있는 지킴이들: (이름, 소켓). 죽은 지킴이가 남긴 소켓과 상태 파일은 치운다
pub fn alive() -> Vec<(String, PathBuf)> {
    let socks: Vec<(String, String, PathBuf)> = std::fs::read_dir(dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let stem = path.file_name()?.to_str()?.strip_suffix(".sock")?.to_owned();
            let (name, pid) = stem.rsplit_once('.')?;
            Some((name.to_owned(), pid.to_owned(), path))
        })
        .collect();
    if socks.is_empty() {
        return Vec::new();
    }
    // 그 pid가 살아 있고 정말 지킴이인가. 다시 켠 뒤 다른 프로그램이 같은 pid를 받았을 수 있다.
    // 터미널을 띄울 때마다 불리므로 소켓마다 ps를 돌리지 않고 한 번에 묻는다
    let pids = socks.iter().map(|(_, pid, _)| pid.as_str()).collect::<Vec<_>>().join(",");
    let listed = std::process::Command::new("/bin/ps").args(["-o", "pid=,args=", "-p", &pids]).output().map(|out| String::from_utf8_lossy(&out.stdout).into_owned()).unwrap_or_default();
    let holders: std::collections::HashSet<&str> = listed.lines().filter(|line| line.contains("--hold")).filter_map(|line| line.split_whitespace().next()).collect();
    let mut out = Vec::new();
    for (name, pid, path) in socks {
        if holders.contains(pid.as_str()) {
            let now = std::fs::read_to_string(path.with_extension("as")).ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
            out.push((now.unwrap_or(name), path));
        } else {
            let _ = std::fs::remove_file(&path);
            let _ = std::fs::remove_file(path.with_extension("as"));
            let _ = std::fs::remove_file(crate::state_dir().join(format!("{name}.{pid}")));
        }
    }
    out
}

/// 그 세션을 쥐고 있는 지킴이의 소켓
pub fn find(name: &str) -> Option<PathBuf> {
    alive().into_iter().find(|(n, _)| n == name).map(|(_, path)| path)
}

/// 세션의 ID가 바뀌었다(/clear, /resume). 그 지킴이를 이제 새 ID로 찾게 적어 둔다.
/// 소켓과 상태 파일의 이름은 터미널 안의 프로그램이 쥐고 있어서 못 바꾼다
pub fn rename(from: &str, to: &str) {
    if let Some(sock) = find(from) {
        let _ = std::fs::write(sock.with_extension("as"), to);
    }
}

/// names에 없는 지킴이 가운데 아무 앱도 붙어 있지 않은 것을 끝낸다. 다른 앱(개발판 등)이 붙어 쓰는 것은 건드리지 않는다
pub fn keep(names: &[String]) {
    for (name, sock) in alive() {
        if names.contains(&name) {
            continue;
        }
        if let Ok((mut link, mut reader)) = attach(&sock) {
            link.kill();
            // 지킴이는 지난 화면을 다 보낸 뒤에야 입력을 읽는다. 끊지 않고 끝날 때까지 받아 준다
            let _ = reader.set_read_timeout(Some(Duration::from_secs(5)));
            let _ = std::io::copy(&mut reader, &mut std::io::sink());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_until(reader: &mut UnixStream, want: &str) -> String {
        reader.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut got = Vec::new();
        let mut buf = [0u8; 4096];
        while !String::from_utf8_lossy(&got).contains(want) {
            let n = reader.read(&mut buf).unwrap_or(0);
            assert!(n > 0, "wanted {want:?}, got {:?}", String::from_utf8_lossy(&got));
            got.extend(&buf[..n]);
        }
        String::from_utf8_lossy(&got).into_owned()
    }

    /// 켠 모드는 남고 끈 모드는 빠진다. 제어열이 끊겨 와도 읽는다
    #[test]
    fn modes_that_are_still_on_are_replayed() {
        let mut m = Modes::default();
        m.feed(b"hi\x1b[?2004h\x1b[?1004;25h text \x1b[>1u\x1b[?25l\x1b[2J\x1b[?10");
        m.feed(b"49h\x1b[?1049l\x1b[>5u\x1b[<u\x1b[?u");
        assert_eq!(String::from_utf8(m.replay()).unwrap(), "\x1b[?1004h\x1b[?2004h\x1b[>1u");
    }

    /// 붙었다 떨어졌다 다시 붙어도 안의 프로그램은 그대로 돌고, 지난 화면을 돌려받는다
    #[test]
    fn a_program_outlives_its_client_and_replays_its_screen() {
        let sock = std::env::temp_dir().join(format!("julgi-hold-test-{}.sock", std::process::id()));
        let served = sock.clone();
        let argv = ["/bin/sh".to_owned(), "-c".to_owned(), "echo started; cat".to_owned()];
        let holder = thread::spawn(move || serve(&served, 80, 24, "/tmp", &argv, None, false));
        for _ in 0..250 {
            if sock.exists() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }

        let (mut link, mut reader) = attach(&sock).unwrap();
        assert!(link.pid > 0);
        read_until(&mut reader, "started");
        // 한 앱이 붙어 있는 동안 다른 앱은 못 붙는다
        assert_eq!(attach(&sock).err().as_deref(), Some("BUSY"));
        link.write(b"first\n").unwrap();
        read_until(&mut reader, "first");
        drop((link, reader));

        // 앱이 떨어진 것을 지킴이가 알 때까지 잠깐 걸린다
        let (mut link, mut reader) = (0..100).find_map(|_| attach(&sock).ok().or_else(|| { thread::sleep(Duration::from_millis(20)); None })).expect("reattach");
        let replay = read_until(&mut reader, "first");
        assert!(replay.contains("started"), "{replay:?}");
        link.resize(100, 30).unwrap();
        link.write(b"second\n").unwrap();
        read_until(&mut reader, "second");

        link.kill();
        assert!(holder.join().unwrap().is_ok());
        assert!(!sock.exists());
    }
}
