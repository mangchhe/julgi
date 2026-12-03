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
  const { resolveLang, setLang, setDict } = await import("./i18n");
  setDict((await import("./i18n/en")).EN);
  let want: unknown;
  try {
    want = JSON.parse((await invoke<string | null>("config_load")) ?? "{}").lang;
  } catch {
    want = undefined;
  }
  setLang(resolveLang(want));
  void invoke("set_lang", { lang: resolveLang(want) }).catch(() => {});
  // 두 번째 창(관제)은 같은 앱을 ?view=monitor로 연다. 상태는 메인 창이 보내 준다
  if (new URLSearchParams(location.search).get("view") === "monitor") {
    const { default: Monitor } = await import("./Monitor");
    return void ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Monitor />);
  }
  const { default: App } = await import("./App");
  // StrictMode는 쓰지 않는다. 개발 중 이중 마운트가 셸을 두 번 띄운다.
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
}
void start();
