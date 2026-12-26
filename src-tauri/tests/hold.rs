//! 실제 실행 파일을 지킴이로 띄워 본다: 앱이 하는 것처럼 띄우고, 붙고, 떨어졌다 다시 찾고, 주인 없는 것을 치운다
use julgi_lib::hold;
use std::{io::Read, os::unix::net::UnixStream, path::Path, thread, time::Duration};

fn read_until(reader: &mut UnixStream, want: &str) -> String {
    reader.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
    let mut got = Vec::new();
    let mut buf = [0u8; 4096];
    while !String::from_utf8_lossy(&got).contains(want) {
        let n = reader.read(&mut buf).unwrap_or(0);
        assert!(n > 0, "wanted {want:?}, got {:?}", String::from_utf8_lossy(&got));
        got.extend(&buf[..n]);
    }
    String::from_utf8_lossy(&got).into_owned()
}

#[test]
fn the_app_binary_holds_a_terminal_that_is_found_again_and_cleaned_up() {
    // 소켓 경로가 짧아야 한다(104바이트). 진짜 ~/.julgi는 건드리지 않는다
    let home = format!("/tmp/jh{}", std::process::id());
    std::fs::create_dir_all(&home).unwrap();
    // SAFETY: 이 파일의 시험은 이것 하나라 다른 스레드가 환경을 읽지 않는다
    unsafe { std::env::set_var("HOME", &home) };
    let exe = Path::new(env!("CARGO_BIN_EXE_julgi"));
    let name = "11111111-1111-4111-8111-111111111111";
    let argv = ["/bin/sh", "-c", "head -c 300000 /dev/zero | tr '\\0' x; echo; echo term=$JULGI_TERM mark=$MARK gone=${GONE:-none}; cat"].map(str::to_owned);
    // SAFETY: 위와 같다
    unsafe { std::env::set_var("GONE", "leaked") };
    let sock = hold::start_from(exe, name, 80, 24, "/tmp", &argv, &[("MARK", "set".to_owned())], &["GONE".to_owned()]).unwrap();

    // 덮어쓴 환경은 들어가고 지운 환경은 빠지고, 상태 파일 이름은 소켓과 같은 줄기다
    let (link, mut reader) = hold::attach(&sock).unwrap();
    let first = read_until(&mut reader, "gone=");
    assert!(first.contains(&format!("term={}", link.stem)) && first.contains("mark=set") && first.contains("gone=none"), "{first:?}");
    assert_eq!(hold::find(name).as_deref(), Some(sock.as_path()));
    drop((link, reader));

    // 열린 세션 목록에 있으면 남고, 없으면 끝난다
    thread::sleep(Duration::from_millis(200));
    hold::keep(&[name.to_owned()]);
    assert!(hold::find(name).is_some());
    // 세션의 ID가 바뀌면 새 ID로 찾고, 새 ID가 목록에 있으면 남는다
    let moved = "33333333-3333-4333-8333-333333333333";
    hold::rename(name, moved);
    assert!(hold::find(name).is_none() && hold::find(moved).is_some());
    hold::keep(&[moved.to_owned()]);
    assert!(hold::find(moved).is_some());
    let name = moved;
    hold::keep(&[]);
    for _ in 0..100 {
        if hold::find(name).is_none() {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    assert!(hold::find(name).is_none());

    // 셸은 붙어 있던 앱이 떨어지면 같이 끝난다
    let sock = hold::start_from(exe, hold::SHELL, 80, 24, "/tmp", &["/bin/cat".to_owned()], &[], &[]).unwrap();
    drop(hold::attach(&sock).unwrap());
    for _ in 0..100 {
        if !sock.exists() {
            break;
        }
        thread::sleep(Duration::from_millis(50));
    }
    assert!(!sock.exists());
    let _ = std::fs::remove_dir_all(&home);
}
