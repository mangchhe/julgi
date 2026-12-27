import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openPath } from "@tauri-apps/plugin-opener";
import { config } from "./model";
import { md } from "./md";
import { langOf, paint } from "./CodeReview";
import { tr } from "./i18n";
import GitGraph from "./GitGraph";

/** dir: 파일이 아니라 폴더를 연다(왼쪽 목록만 펴고 파일은 고르게 둔다) */
/** url이 있으면 파일이 아니라 띄워 둔 서버의 화면이다(WebPeek). 그때 path는 그 주소다 */
export type FileTarget = { path: string; line?: number; dir?: boolean; url?: string };

/** Julgi 안에서 파일을 펴 본다. 터미널에서 ⌘ 클릭한 경로와 스킬 목록이 이 이벤트로 연다 */
export const openFile = (target: FileTarget) => window.dispatchEvent(new CustomEvent<FileTarget>("julgi:file", { detail: target }));

/** 밖의 앱으로 연다: 설정에 정해 둔 편집기, 없으면 macOS가 정한 앱 */
export async function openOutside(path: string) {
  const app = config.editor.trim();
  if (app && (await invoke<boolean>("path_open_with", { path, app }).catch(() => false))) return;
  await openPath(path).catch(() => {});
}

/** 폴더 목록의 한 줄: 폴더(안에 든 것들)거나 파일 */
type Node = { name: string; path: string; kids?: Node[] };
/** 상대 경로들을 폴더 나무로. 폴더가 먼저, 그다음 파일, 각각 이름순 */
function tree(files: string[]): Node[] {
  const root: Node = { name: "", path: "", kids: [] };
  for (const file of files) {
    let at = root;
    const parts = file.split("/");
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let next = at.kids!.find((k) => k.name === name);
      if (!next) at.kids!.push((next = i === parts.length - 1 ? { name, path } : { name, path, kids: [] }));
      at = next;
    });
  }
  const sort = (n: Node) => (n.kids?.sort((a, b) => Number(!!b.kids) - Number(!!a.kids) || a.name.localeCompare(b.name)), n.kids?.forEach(sort));
  sort(root);
  return root.kids!;
}

/**
 * 파일을 보고 고치는 창. 왼쪽에는 그 파일이 든 레포의 폴더 목록, 오른쪽에는 고른 파일.
 * 마크다운은 그려서, 그림은 그림으로, 나머지는 줄 번호와 함께 보여 준다. 글 파일은 E로 고치고 ⌘S로 저장한다.
 * 글이 아니거나 너무 크면 읽지 않고 밖의 앱으로 넘긴다. 고치는 중이 아닐 때의 Esc와 O는 App의 전역 키 처리가 받는다
 */
/** 밖(앱의 키 처리)에서 이 창을 닫기 전에 묻는다. 저장하지 않은 글이 있으면 한 번은 막는다 */
export const fileGuard = { sure: (): boolean => true };

export default function FileView({ target, onClose }: { target: FileTarget; onClose: () => void }) {
  // 지금 보는 파일. 폴더로 열었으면 비어 있다
  const [path, setPath] = useState(target.dir ? "" : target.path);
  const [line, setLine] = useState(target.line);
  const [text, setText] = useState<string>();
  const [image, setImage] = useState<string>();
  const [root, setRoot] = useState("");
  const [files, setFiles] = useState<string[]>([]);
  const [shut, setShut] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  // 고치는 중이면 그 글. 아니면 undefined
  const [draft, setDraft] = useState<string>();
  const [note, setNote] = useState("");
  // 파일 대신 이 레포의 깃 그래프를 본다
  const [graph, setGraph] = useState(false);
  const leave = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const gutter = useRef<HTMLPreElement>(null);
  const isImage = /\.(png|jpe?g|gif|webp|svg)$/i.test(path);
  const isMd = /\.(md|markdown)$/i.test(path);
  const [raw, setRaw] = useState(!isMd || !!target.line);
  // 글 칸은 줄 끝을 \n으로만 다룬다. \r\n인 파일은 \n으로 고치고 저장할 때 되돌린다
  const plain = useMemo(() => text?.replace(/\r\n/g, "\n"), [text]);
  const dirty = draft !== undefined && draft !== plain;

  useEffect(() => {
    void invoke<[string, string[]] | null>("dir_tree", { path: target.path }).then((got) => got && (setRoot(got[0]), setFiles(got[1])), () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target.path]);
  useEffect(() => {
    setText(undefined);
    setImage(undefined);
    setDraft(undefined);
    setNote("");
    setRaw(!/\.(md|markdown)$/i.test(path) || !!line);
    if (!path) return;
    // 처음 연 파일이 글이 아니면 밖의 앱으로 넘기고 닫는다. 목록에서 고른 것이면 창은 두고 알리기만 한다
    // 읽는 사이 다른 파일로 옮겼으면 늦게 온 것은 버린다. 그대로 그리면 새 파일 자리에 앞 파일의 글이 뜬다
    let live = true;
    const outside = () => live && (path === target.path && !target.dir ? (void openOutside(path), onClose()) : (void openOutside(path), setNote(tr`글이 아니거나 너무 커서 밖의 앱으로 열었다`)));
    if (/\.(png|jpe?g|gif|webp|svg)$/i.test(path)) void invoke<string>("file_image", { path }).then((got) => live && setImage(got), outside);
    else void invoke<string>("file_read", { path }).then((got) => live && setText(got), outside);
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  useEffect(() => {
    // 찾기 줄이나 파일 찾기 칸에 치는 중이면 초점을 뺏지 않는다. 뺏으면 다음 Enter와 Esc가 창으로 가서 창이 닫힌다
    if (draft === undefined && !(document.activeElement instanceof HTMLInputElement && box.current?.contains(document.activeElement))) box.current?.focus();
    if (text !== undefined && line) box.current?.querySelector(`[data-n="${line}"]`)?.scrollIntoView({ block: "center" });
  }, [text, line, raw, draft === undefined]);
  // 맨 위의 머리말(--- 사이)은 그리지 않고 글 그대로 둔다
  const [front, body] = useMemo(() => {
    const m = text?.match(/^---\n([\s\S]*?)\n---\n?/);
    return m ? [m[1], text!.slice(m[0].length)] : ["", text ?? ""];
  }, [text]);
  // 확장자로 언어를 골라 줄마다 색칠한다. 모르는 언어와 아주 큰 파일(5000줄 넘음)은 색 없이 둔다
  const painted = useMemo(() => {
    const rows = (text ?? "").split("\n");
    const lang = langOf(path);
    return lang && rows.length <= 5000 ? rows.map((l) => paint(l, lang)) : [];
  }, [text, path]);
  // 고치는 동안에도 색칠한다: 글 칸 뒤에 색칠한 글을 똑같은 자리에 깔고, 글 칸의 글자는 비치게 한다. 아주 긴 파일(1500줄 넘음)은 색 없이 둔다
  const paintedDraft = useMemo(() => {
    if (draft === undefined) return undefined;
    const lang = langOf(path);
    const rows = draft.split("\n");
    if (!lang || rows.length > 1500) return undefined;
    const plain = (l: string) => l.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    return rows.map((l) => paint(l, lang) ?? plain(l)).join("\n") + "\n";
  }, [draft, path]);
  const paintRef = useRef<HTMLPreElement>(null);
  // 고치는 중에 치던 낱말로 시작하는, 이 파일에 이미 있는 낱말들. Tab으로 넣는다
  // ponytail: 이 파일의 낱말만 본다(언어를 모른다). 자리는 글자 수로 셈해서 한글·탭이 섞인 줄에서는 조금 어긋난다. 제대로 하려면 언어 서버를 붙인다
  const [hint, setHint] = useState<{ words: string[]; pos: number; len: number; top: number; left: string }>();
  const suggest = (el: HTMLTextAreaElement) => {
    const pos = el.selectionStart;
    const before = el.value.slice(0, pos);
    const part = el.selectionEnd === pos && !/[\w$]/.test(el.value[pos] ?? "") ? before.match(/[\w$]{2,}$/)?.[0] : undefined;
    if (!part) return setHint(undefined);
    const low = part.toLowerCase();
    const words = [...new Set(el.value.match(/[\w$]{3,}/g) ?? [])].filter((w) => w !== part && w.toLowerCase().startsWith(low)).slice(0, 6);
    if (!words.length) return setHint(undefined);
    const row = before.split("\n");
    const col = row[row.length - 1].length - part.length;
    setHint({ words, pos, len: part.length, top: 12 + row.length * 12.5 * 1.55 - el.scrollTop, left: `calc(${col}ch - ${el.scrollLeft}px)` });
  };
  /** 깃 그래프에서 브랜치를 옮기거나 커밋을 가져오면 폴더가 달라진다. 목록과 보던 파일을 다시 읽는다(고치던 글은 건드리지 않는다) */
  const reread = () => {
    void invoke<[string, string[]] | null>("dir_tree", { path: root || target.path }).then((got) => got && (setRoot(got[0]), setFiles(got[1])), () => {});
    if (path && draft === undefined && !isImage) void invoke<string>("file_read", { path }).then(setText, () => setNote(tr`이 파일은 지금 브랜치에 없다`));
  };
  const take = (el: HTMLTextAreaElement, word: string) => {
    el.setRangeText(word, el.selectionStart - hint!.len, el.selectionStart, "end");
    setDraft(el.value);
    setHint(undefined);
  };
  // 한글처럼 글자를 조합하는 동안에는 색칠본을 감추고 글 칸의 글자를 그대로 보여 준다. 조합 중인 글자와 밑줄은 글 칸만 그릴 수 있다
  const [composing, setComposing] = useState(false);
  // 새 파일 만들기: 칸이 열려 있으면 그 경로(레포 맨 위부터)
  const [fresh, setFresh] = useState<string>();
  // 같은 칸으로 이름도 바꾼다: 옮길 파일(레포 맨 위부터의 경로)이 있으면 새로 만들지 않고 그 파일을 옮긴다
  const [moving, setMoving] = useState<string>();
  const create = () => {
    if (!fresh?.trim() || !sure()) return;
    if (moving) {
      if (fresh.trim() === moving) return setFresh(undefined), setMoving(undefined);
      return void invoke<string>("file_move", { root, from: moving, to: fresh.trim() }).then(
        (made) => {
          setFiles((old) => [...old.filter((f) => f !== moving), fresh.trim()].sort());
          setFresh(undefined);
          setMoving(undefined);
          setPath(made);
          setNote(tr`옮겼다`);
        },
        (why) => setNote(String(why)),
      );
    }
    void invoke<string>("file_create", { root, rel: fresh.trim() }).then(
      (made) => {
        setFiles((old) => [...old, fresh.trim()].sort());
        setFresh(undefined);
        setGraph(false);
        setLine(undefined);
        setPath(made);
        setNote(tr`만들었다. E로 고친다`);
      },
      (why) => setNote(String(why)),
    );
  };
  // 파일 안에서 찾기(⌘F): 찾는 말이 든 줄들을 차례로 오간다. undefined면 찾기 줄이 닫혀 있다
  const [find, setFind] = useState<string>();
  const [findAt, setFindAt] = useState(0);
  const found = useMemo(() => {
    const word = find?.trim().toLowerCase();
    if (!word) return [];
    return (draft ?? text ?? "").split("\n").flatMap((l, i) => (l.toLowerCase().includes(word) ? [i + 1] : []));
  }, [find, draft, text]);
  /** 찾은 줄로 간다. 보는 중이면 그 줄을 칠하고, 고치는 중이면 글 칸을 그 줄로 밀고 찾은 말을 골라 둔다 */
  const goFound = (step: number) => {
    if (!found.length) return;
    // 아직 아무 데도 안 갔을 때(-1) 거꾸로 가면 맨 끝이다
    const at = ((((findAt < 0 && step < 0 ? 0 : findAt) + step) % found.length) + found.length) % found.length;
    setFindAt(at);
    const box = document.querySelector<HTMLTextAreaElement>(".fv-edit");
    if (draft !== undefined && box) {
      const rows = draft.split("\n");
      const start = rows.slice(0, found[at] - 1).reduce((n, l) => n + l.length + 1, 0) + rows[found[at] - 1].toLowerCase().indexOf(find!.trim().toLowerCase());
      box.setSelectionRange(start, start + find!.trim().length);
      box.scrollTop = Math.max(0, (found[at] - 4) * parseFloat(getComputedStyle(box).lineHeight));
    } else {
      setRaw(true);
      setLine(found[at]);
    }
  };
  // 바꾸기: 고치는 중에만. 찾은 말을 지금 것 하나만, 또는 모두 바꾼다(찾기와 같이 대소문자를 가리지 않는다)
  const [swap, setSwap] = useState("");
  const replace = (all: boolean) => {
    const word = find?.trim();
    if (draft === undefined || !word || !found.length) return;
    const pattern = new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
    if (all) return setDraft(draft.replace(pattern, () => swap)), setNote(tr`${draft.match(pattern)?.length ?? 0}곳을 바꿨다`);
    // 지금 고른 줄의 첫 일치 하나만
    const rows = draft.split("\n");
    const at = found[Math.min(found.length - 1, Math.max(0, findAt))] - 1;
    rows[at] = rows[at].replace(new RegExp(pattern.source, "i"), () => swap);
    setDraft(rows.join("\n"));
  };
  const nodes = useMemo(() => tree(files), [files]);
  const rel = root && path.startsWith(root + "/") ? path.slice(root.length + 1) : "";
  // 찾는 말이 있으면 나무 대신 맞는 파일을 죽 늘어놓는다
  const hits = useMemo(() => (query.trim() ? files.filter((f) => f.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 200) : []), [files, query]);

  /** 고치던 것이 남아 있으면 한 번은 막고 알린다. 3초 안에 한 번 더 하면 버리고 간다 */
  const sure = () => {
    if (!dirty || Date.now() < leave.current) return true;
    leave.current = Date.now() + 3000;
    setNote(tr`저장하지 않은 것이 있다. 한 번 더 누르면 버린다`);
    return false;
  };
  fileGuard.sure = sure;
  useEffect(() => () => void (fileGuard.sure = () => true), []);
  // 찾는 말이 파일 내용에 나오는 자리들(치기를 멈추면 찾는다)
  const [inside, setInside] = useState<[string, number, string][]>([]);
  useEffect(() => {
    const word = query.trim();
    if (word.length < 2 || !root) return setInside([]);
    // 치는 사이 늦게 온 옛 결과는 버린다
    let live = true;
    const wait = setTimeout(() => void invoke<[string, number, string][]>("repo_grep", { root, word }).then((got) => live && setInside(got), () => live && setInside([])), 250);
    return () => (clearTimeout(wait), void (live = false));
  }, [query, root]);
  // 글에서 ⌘ 클릭한 낱말을 레포에서 찾는다
  const lookUp = (e: React.MouseEvent) => {
    if (!e.metaKey) return;
    const at = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const all = at?.startContainer.textContent ?? "";
    const word = (all.slice(0, at?.startOffset).match(/[\w$]+$/)?.[0] ?? "") + (all.slice(at?.startOffset).match(/^[\w$]+/)?.[0] ?? "");
    if (word.length > 1) e.preventDefault(), setQuery(word);
  };
  const pick = (file: string) => {
    if (!sure()) return;
    setGraph(false);
    setLine(undefined);
    setPath(root + "/" + file);
  };
  /** 보던 파일을 휴지통으로. 한 번은 묻고 3초 안에 한 번 더 누르면 보낸다 */
  const trashAt = useRef({ rel: "", until: 0 }); // 물어본 파일과 그 물음이 통하는 때까지. 다른 파일에는 통하지 않는다
  const trash = () => {
    if (trashAt.current.rel !== rel || Date.now() > trashAt.current.until) return (trashAt.current = { rel, until: Date.now() + 3000 }), setNote(tr`한 번 더 누르면 휴지통으로 보낸다. Finder의 휴지통에서 되찾을 수 있다`);
    trashAt.current = { rel: "", until: 0 };
    void invoke("file_trash", { root, rel }).then(
      () => {
        setFiles((old) => old.filter((f) => f !== rel));
        setPath("");
        setNote(tr`휴지통으로 보냈다`);
      },
      (why) => setNote(String(why)),
    );
  };
  const save = () => {
    if (draft === undefined || text === undefined) return;
    const out = text.includes("\r\n") ? draft.replace(/\n/g, "\r\n") : draft;
    void invoke("file_write", { path, text: out, was: text }).then(
      () => (setText(out), setDraft(draft), setNote(tr`저장했다`)),
      (why) => setNote(String(why)),
    );
  };
  const onKey = (e: React.KeyboardEvent) => {
    const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement;
    if (e.metaKey && e.key === "s") return e.preventDefault(), save();
    if (e.metaKey && e.key === "f" && (text !== undefined || draft !== undefined) && !graph) return e.preventDefault(), e.stopPropagation(), setFind(find ?? ""), setFindAt(-1), void setTimeout(() => box.current?.querySelector<HTMLInputElement>(".fv-q")?.select(), 0);
    if (hint && e.target instanceof HTMLTextAreaElement && !e.nativeEvent.isComposing) {
      // 후보를 띄운 뒤 커서가 딴 데로 갔으면(Ctrl+A, ⌘A 따위) 그 후보는 낡았다. Tab은 맨 위 후보를 넣는다. 방향키는 가로채지 않는다
      const fresh = e.target.selectionStart === hint.pos && e.target.selectionEnd === hint.pos;
      if (e.key === "Tab" && fresh) return e.preventDefault(), take(e.target, hint.words[0]);
      if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), setHint(undefined);
      if (!["Shift", "Alt", "Control", "Meta"].includes(e.key) && (e.key.length > 1 || e.metaKey || e.ctrlKey || !fresh)) setHint(undefined);
    }
    if (e.key === "Escape" && typing) {
      e.preventDefault();
      e.stopPropagation();
      // 찾기 칸에서는 찾는 말을 지우고, 고치는 중에는 고치기를 끝낸다
      if (e.target instanceof HTMLInputElement) return setQuery(""), box.current?.focus();
      if (sure()) setDraft(undefined);
      return;
    }
    if (e.key === "Tab" && e.target instanceof HTMLTextAreaElement) {
      // 탭 키는 칸을 옮기지 않고 들여쓰기를 넣는다. 그 파일이 탭으로 들여 썼으면 탭, 아니면 빈칸 둘
      e.preventDefault();
      e.target.setRangeText(/^\t/m.test(e.target.value) ? "\t" : "  ", e.target.selectionStart, e.target.selectionEnd, "end");
      setDraft(e.target.value);
      return;
    }
    if (typing) return;
    if (e.key === "g" && root) e.preventDefault(), setGraph(!graph);
    else if (e.key === "e" && plain !== undefined && !isImage && !graph) {
      // 이미 고치는 중이면 고치던 글을 그대로 두고 글 칸으로만 간다
      e.preventDefault();
      if (draft === undefined) setDraft(plain), setNote("");
      else document.querySelector<HTMLTextAreaElement>(".fv-edit")?.focus();
    }
    else if (e.key === "/") e.preventDefault(), box.current?.querySelector<HTMLInputElement>(".fv-find")?.focus();
  };
  const name = path.split("/").pop() || root.split("/").pop();
  const row = (n: Node, depth: number): React.ReactNode => {
    const open = n.kids ? !(shut[n.path] ?? !(rel === n.path || rel.startsWith(n.path + "/"))) : false;
    return (
      <div key={n.path}>
        <button type="button" tabIndex={-1} className={"fv-node" + (n.kids ? " dir" : "") + (rel === n.path ? " on" : "")} style={{ paddingLeft: 10 + depth * 14 }} title={n.path} onClick={() => (n.kids ? setShut({ ...shut, [n.path]: open }) : pick(n.path))}>
          <i>{n.kids ? (open ? "▾" : "▸") : ""}</i>
          <span>{n.name}</span>
        </button>
        {open && n.kids!.map((k) => row(k, depth + 1))}
      </div>
    );
  };
  return (
    <div className="pal-back wide fv-back" onMouseDown={() => sure() && onClose()}>
      <div className="fv" ref={box} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        {files.length > 0 && (
          <div className="fv-tree">
            <div className="fv-tools">
              <input className="fv-find" tabIndex={-1} value={query} placeholder={tr`파일·내용 찾기 ( / )`} onChange={(e) => setQuery(e.target.value)} />
              <button type="button" tabIndex={-1} className="fv-new" title={tr`새 파일 만들기`} onClick={() => (setMoving(undefined), setFresh(fresh === undefined || moving ? (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/") + 1) : "") : undefined))}>
                +
              </button>
            </div>
            {fresh !== undefined && (
              <input
                className="fv-find fv-fresh"
                autoFocus
                tabIndex={-1}
                value={fresh}
                placeholder={moving ? tr`새 이름이나 옮길 경로 · Enter` : tr`새 파일 경로 (예: src/a.ts) · Enter`}
                onChange={(e) => setFresh(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(), e.stopPropagation(), create();
                  else if (e.key === "Escape") e.preventDefault(), e.stopPropagation(), setFresh(undefined), setMoving(undefined), box.current?.focus();
                }}
              />
            )}
            <div className="fv-nodes">
              {query.trim()
                ? hits.map((f) => (
                    <button key={f} type="button" tabIndex={-1} className={"fv-node" + (rel === f ? " on" : "")} style={{ paddingLeft: 10 }} title={f} onClick={() => pick(f)}>
                      <i />
                      <span>{f}</span>
                    </button>
                  ))
                : nodes.map((n) => row(n, 0))}
              {inside.length > 0 && <div className="fv-in">{tr`내용에서`}{inside.length === 200 ? " · 200+" : ` · ${inside.length}`}</div>}
              {inside.map(([f, no, textAt]) => (
                <button key={f + ":" + no} type="button" tabIndex={-1} className={"fv-node fv-hit" + (rel === f && line === no ? " on" : "")} title={`${f}:${no}\n${textAt}`} onClick={() => sure() && (setGraph(false), setPath(root + "/" + f), setLine(no), setRaw(true))}>
                  <span>
                    <b>{f.split("/").pop()}:{no}</b> {textAt}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="fv-main">
          <div className="fv-head">
            <b>{graph ? root.split("/").pop() : name}</b>
            <small title={path || root}>{graph ? tr`모든 브랜치의 이력 · 최근 200개` : note || path || root}</small>
            {root && draft === undefined && (
              <button type="button" tabIndex={-1} className={graph ? "go" : ""} onClick={() => setGraph(!graph)}>
                {tr`깃 그래프`} <kbd>G</kbd>
              </button>
            )}
            {graph ? null : draft !== undefined ? (
              <>
                <button type="button" tabIndex={-1} className={dirty ? "go" : ""} onClick={save}>
                  {tr`저장`} <kbd>⌘S</kbd>
                </button>
                <button type="button" tabIndex={-1} onClick={() => sure() && setDraft(undefined)}>
                  {tr`그만 고치기`} <kbd>Esc</kbd>
                </button>
              </>
            ) : (
              <>
                {text !== undefined && !isImage && (
                  <button type="button" tabIndex={-1} onClick={() => (setDraft(plain), setNote(""))}>
                    {tr`고치기`} <kbd>E</kbd>
                  </button>
                )}
                {root && rel && files.includes(rel) && (
                  <>
                    <button type="button" tabIndex={-1} onClick={() => (setMoving(rel), setFresh(rel))}>
                      {tr`이름 바꾸기`}
                    </button>
                    <button type="button" tabIndex={-1} onClick={trash}>
                      {tr`휴지통으로`}
                    </button>
                  </>
                )}
                {isMd && (
                  <button type="button" tabIndex={-1} onClick={() => setRaw(!raw)}>
                    {raw ? tr`그려서 보기` : tr`글 그대로 보기`}
                  </button>
                )}
                {path && (
                  <button type="button" tabIndex={-1} onClick={() => (void openOutside(path), onClose())}>
                    {tr`밖에서 열기`} <kbd>O</kbd>
                  </button>
                )}
              </>
            )}
          </div>
          {find !== undefined && !graph && (
            <div className="fv-findbar">
              <input
                className="fv-find fv-q"
                autoFocus
                tabIndex={-1}
                value={find}
                placeholder={tr`이 파일에서 찾기 · Enter 다음 · ⇧Enter 이전`}
                onChange={(e) => (setFind(e.target.value), setFindAt(-1))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(), e.stopPropagation(), goFound(e.shiftKey ? -1 : 1);
                  else if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    setFind(undefined);
                    // 고치는 중이면 글 칸으로 돌아가 찾은 자리에서 이어 친다
                    (document.querySelector<HTMLElement>(".fv-edit") ?? box.current)?.focus();
                  }
                }}
              />
              <small>{find.trim() ? (found.length ? `${Math.min(found.length, Math.max(1, findAt + 1))} / ${found.length}` : tr`없음`) : ""}</small>
              {draft !== undefined && (
                <>
                  <input
                    className="fv-find fv-swap"
                    tabIndex={-1}
                    value={swap}
                    placeholder={tr`바꿀 말`}
                    onChange={(e) => setSwap(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(), e.stopPropagation(), replace(e.metaKey);
                      else if (e.key === "Escape") e.preventDefault(), e.stopPropagation(), setFind(undefined), document.querySelector<HTMLElement>(".fv-edit")?.focus();
                    }}
                  />
                  <button type="button" tabIndex={-1} title={tr`지금 줄의 것 하나를 바꾼다 (바꿀 말 칸에서 Enter)`} onClick={() => replace(false)}>
                    {tr`바꾸기`}
                  </button>
                  <button type="button" tabIndex={-1} title={tr`이 파일의 것을 모두 바꾼다 (바꿀 말 칸에서 ⌘Enter)`} onClick={() => replace(true)}>
                    {tr`모두`}
                  </button>
                </>
              )}
            </div>
          )}
          <div className="fv-body">
            {graph ? (
              <div className="fv-graph">
                <GitGraph cwd={root} onDone={reread} />
              </div>
            ) : !path ? (
              <small className="fv-wait">{tr`왼쪽에서 파일을 고른다`}</small>
            ) : isImage ? (
              image ? <img className="fv-image" src={image} alt={name} /> : <small className="fv-wait">{tr`읽는 중`}</small>
            ) : text === undefined ? (
              <small className="fv-wait">{tr`읽는 중`}</small>
            ) : draft !== undefined ? (
              <div className="fv-edit-wrap">
                {/* 줄 번호. 글 칸을 밀면 같이 민다 */}
                <pre className="fv-gutter" ref={gutter} aria-hidden="true">
                  {draft.split("\n").map((_, i) => i + 1).join("\n")}
                </pre>
                <div className="fv-edit-stack">
                  {paintedDraft !== undefined && <pre className="fv-edit-paint" ref={paintRef} aria-hidden="true" style={composing ? { visibility: "hidden" } : undefined} dangerouslySetInnerHTML={{ __html: paintedDraft }} />}
                  <textarea
                    className={"fv-edit" + (paintedDraft !== undefined && !composing ? " painted" : "")}
                    onCompositionStart={() => setComposing(true)}
                    onCompositionEnd={() => setComposing(false)}
                    autoFocus
                    spellCheck={false}
                    wrap="off"
                    value={draft}
                    onChange={(e) => (setDraft(e.target.value), (e.nativeEvent as InputEvent).isComposing ? setHint(undefined) : suggest(e.target))}
                    onMouseDown={() => setHint(undefined)}
                    onBlur={() => setHint(undefined)}
                    onScroll={(e) => {
                      setHint(undefined);
                      if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop;
                      if (paintRef.current) (paintRef.current.scrollTop = e.currentTarget.scrollTop), (paintRef.current.scrollLeft = e.currentTarget.scrollLeft);
                    }}
                  />
                  {hint && (
                    <div className="fv-hint" style={{ top: hint.top, left: hint.left }}>
                      {hint.words.map((w, i) => (
                        <div key={w} className={i === 0 ? "on" : ""}>
                          {w}
                        </div>
                      ))}
                      <small>Tab</small>
                    </div>
                  )}
                </div>
              </div>
            ) : raw ? (
              <div className="fv-code" onClick={lookUp}>
                {text.split("\n").map((l, i) => (
                  <div key={i} data-n={i + 1} className={i + 1 === line ? "hit" : ""}>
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
    </div>
  );
}
