import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { tr } from "./i18n";

/** 이 컴퓨터에서 띄운 서버의 주소인가. 미리 보기는 이런 주소만 받는다 */
export const isLocalUrl = (text: string) => {
  try {
    const u = new URL(text);
    return /^https?:$/.test(u.protocol) && (/^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/.test(u.hostname) || u.hostname.endsWith(".localhost"));
  } catch {
    return false;
  }
};

/**
 * 띄워 둔 개발 서버의 화면을 Julgi 안에서 본다. 터미널에서 localhost 주소를 ⌘ 클릭하면 열린다.
 * 브라우저를 대신하려는 것이 아니라 고친 화면을 바로 보려는 것이라, 이 컴퓨터의 주소만 받고 나머지는 밖의 브라우저로 넘긴다
 */
export default function WebPeek({ url, onClose }: { url: string; onClose: () => void }) {
  const [at, setAt] = useState(url);
  const [typed, setTyped] = useState(url);
  const [turn, setTurn] = useState(0);
  const [note, setNote] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const go = () => {
    const next = /^[a-z]+:\/\//i.test(typed.trim()) ? typed.trim() : "http://" + typed.trim();
    if (!isLocalUrl(next)) return setNote(tr`이 컴퓨터의 주소(localhost)만 여기서 본다. 다른 주소는 밖에서 연다`);
    setNote("");
    setAt(next);
    setTurn((n) => n + 1);
  };
  return (
    <div className="pal-back wide fv-back" onMouseDown={onClose}>
      <div
        className="fv web"
        ref={box}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // 주소 칸에서 치는 글자는 여기서 받고, Esc는 창을 닫는다
          if (e.target instanceof HTMLInputElement && e.key !== "Escape") e.stopPropagation();
          if (e.key === "r" && !(e.target instanceof HTMLInputElement) && !e.metaKey) e.preventDefault(), setTurn((n) => n + 1);
        }}
      >
        <div className="fv-main">
          <div className="fv-head">
            <input
              className="fv-find web-at"
              tabIndex={-1}
              value={typed}
              spellCheck={false}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(), go();
                else if (e.key === "Escape") e.preventDefault(), e.stopPropagation(), box.current?.focus();
              }}
            />
            {note && <small>{note}</small>}
            <button type="button" tabIndex={-1} onClick={() => setTurn((n) => n + 1)}>
              {tr`다시 읽기`} <kbd>R</kbd>
            </button>
            <button type="button" tabIndex={-1} onClick={() => void openUrl(at).catch(() => {})}>
              {tr`밖에서 열기`} <kbd>O</kbd>
            </button>
            <button type="button" tabIndex={-1} onClick={onClose}>
              {tr`닫기`} <kbd>Esc</kbd>
            </button>
          </div>
          {/* 안의 쪽은 Julgi의 기능을 부를 수 없다(권한을 주지 않은 다른 출처다) */}
          <iframe key={turn} className="web-frame" src={at} title={at} />
        </div>
      </div>
    </div>
  );
}
