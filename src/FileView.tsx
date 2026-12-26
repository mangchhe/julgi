import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import { config } from "./model";
import { md } from "./md";
import { langOf, paint } from "./CodeReview";
import { tr } from "./i18n";

export type FileTarget = { path: string; line?: number };

/** Julgi 안에서 파일을 펴 본다. 터미널에서 ⌘ 클릭한 경로와 스킬 목록이 이 이벤트로 연다 */
export const openFile = (target: FileTarget) => window.dispatchEvent(new CustomEvent<FileTarget>("julgi:file", { detail: target }));

/** 밖의 앱으로 연다: 설정에 정해 둔 편집기, 없으면 macOS가 정한 앱 */
export async function openOutside(path: string) {
  const app = config.editor.trim();
  if (app && (await invoke<boolean>("path_open_with", { path, app }).catch(() => false))) return;
  await openPath(path).catch(() => {});
}

/**
 * 파일 하나를 읽기만 하는 창. 마크다운은 그려서, 나머지는 줄 번호와 함께 보여 준다.
 * 글이 아니거나(그림, 폴더) 너무 크면 읽지 않고 밖의 앱으로 넘긴다. 키(Esc, O)는 App의 전역 키 처리가 받는다
 */
export default function FileView({ target, onClose }: { target: FileTarget; onClose: () => void }) {
  const [text, setText] = useState<string>();
  // 그림 파일은 글로 읽지 않고 그림으로 보여 준다
  const isImage = /\.(png|jpe?g|gif|webp|svg)$/i.test(target.path);
  const [image, setImage] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  const isMd = /\.(md|markdown)$/i.test(target.path);
  const [raw, setRaw] = useState(!isMd || !!target.line);
  useEffect(() => {
    const outside = () => (void openOutside(target.path), onClose());
    if (isImage) void invoke<string>("file_image", { path: target.path }).then(setImage, outside);
    else void invoke<string>("file_read", { path: target.path }).then(setText, outside);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.path]);
  useEffect(() => {
    box.current?.focus();
    if (text !== undefined && target.line) box.current?.querySelector(`[data-n="${target.line}"]`)?.scrollIntoView({ block: "center" });
  }, [text, target.line, raw]);
  // 맨 위의 머리말(--- 사이)은 그리지 않고 글 그대로 둔다
  const [front, body] = useMemo(() => {
    const m = text?.match(/^---\n([\s\S]*?)\n---\n?/);
    return m ? [m[1], text!.slice(m[0].length)] : ["", text ?? ""];
  }, [text]);
  // 확장자로 언어를 골라 줄마다 색칠한다. 모르는 언어와 아주 큰 파일(5000줄 넘음)은 색 없이 둔다
  const painted = useMemo(() => {
    const rows = (text ?? "").split("\n");
    const lang = langOf(target.path);
    return lang && rows.length <= 5000 ? rows.map((l) => paint(l, lang)) : [];
  }, [text, target.path]);
  const name = target.path.split("/").pop();
  return (
    <div className="pal-back wide fv-back" onMouseDown={onClose}>
      <div
        className="fv"
        ref={box}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="fv-head">
          <b>{name}</b>
          <small title={target.path}>{target.path}</small>
          {isMd && (
            <button type="button" tabIndex={-1} onClick={() => setRaw(!raw)}>
              {raw ? tr`그려서 보기` : tr`글 그대로 보기`}
            </button>
          )}
          <button type="button" tabIndex={-1} onClick={() => (void openOutside(target.path), onClose())}>
            {tr`밖에서 열기`} <kbd>O</kbd>
          </button>
        </div>
        <div className="fv-body">
          {isImage ? (
            image ? <img className="fv-image" src={image} alt={target.path.split("/").pop()} /> : <small className="fv-wait">{tr`읽는 중`}</small>
          ) : text === undefined ? (
            <small className="fv-wait">{tr`읽는 중`}</small>
          ) : raw ? (
            <div className="fv-code">
              {text.split("\n").map((l, i) => (
                <div key={i} data-n={i + 1} className={i + 1 === target.line ? "hit" : ""}>
                  <i>{i + 1}</i>
                  {painted[i] === undefined ? <span>{l || " "}</span> : <span dangerouslySetInnerHTML={{ __html: painted[i]! || " " }} />}
                </div>
              ))}
            </div>
          ) : (
            <>
              {front && <pre className="fv-front">{front}</pre>}
              <div
                className="md fv-md"
                dangerouslySetInnerHTML={{ __html: md(body) }}
                onClick={(e) => {
                  const a = (e.target as HTMLElement).closest("a");
                  if (a) e.preventDefault(), void import("@tauri-apps/plugin-opener").then((o) => o.openUrl(a.href));
                }}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
