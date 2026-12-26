import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";

// 화면 쪽 오류는 ~/.julgi/julgi.log에 남긴다
const report = (kind: string, detail: unknown) => void invoke("log_line", { line: `[${new Date().toISOString()}] ${kind}: ${String(detail)}` }).catch(() => {});
window.addEventListener("error", (e) => report("error", e.message));
window.addEventListener("unhandledrejection", (e) => report("rejection", e.reason));

async function start() {
  // 브라우저에서 바로 열면(화면 확인용) 가짜 뒷단을 붙인다
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) await import("./mock");
  // 언어는 App을 읽기 전에 정한다: 모듈이 읽힐 때 만들어지는 글(설정 항목, 키 목록)도 그 언어로 나오게
  // 셋을 차례로 기다리지 않고 한꺼번에 받는다. App은 이 뒤에 읽혀야 해서, 여기가 빨라야 첫 화면이 빨리 뜬다
  const [{ resolveLang, setLang, setDict }, { EN }, saved] = await Promise.all([import("./i18n"), import("./i18n/en"), invoke<string | null>("config_load").catch(() => null)]);
  setDict(EN);
  let want: unknown;
  try {
    want = JSON.parse(saved ?? "{}").lang;
  } catch {
    want = undefined;
  }
  setLang(resolveLang(want));
  void invoke("set_lang", { lang: resolveLang(want) }).catch(() => {});
  const { default: App } = await import("./App");
  // StrictMode는 쓰지 않는다. 개발 중 이중 마운트가 셸을 두 번 띄운다.
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
}
void start();
