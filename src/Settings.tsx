import Hint from "./Hint";
import qrcode from "qrcode-generator";
import { Fragment, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { config, kilo, DEFAULTS, Account, accountLine } from "./model";
import { THEMES } from "./themes";
import { CORE, MORE } from "./Help";
import { getLang, resolveLang, tr } from "./i18n";
import { argoHost, argoLoginCommand } from "./argo";
import { Rule, DEFAULT_RULES } from "./triageAsk.ts";
import { Bot, SOURCES, newBot, runsToday } from "./bots.ts";
import { setupDiff, setupOf } from "./setup";
import { BACKDROPS, presetOf } from "./backdrops";
import BotFace, { ARTS, faceOf, freeFace, shrinkImage, tintOf } from "./BotFace";

type Key = keyof typeof config;
type Props = {
  onChange: (key: Key, value: string | number | boolean) => void;
  onClose: () => void;
  /** 폰에서 열 주소. 폰에서 보기를 켰을 때만 온다 */
  remoteUrl?: string;
  /** GitHub 연결: 셸 칸에서 gh auth login을 돌린다 */
  onConnect: () => void;
  /** GitLab 연결: 셸 칸에서 glab auth login을 돌린다 */
  onConnectLab: () => void;
  /** Argo CD: 다시 로그인해야 하는 서버들 */
  argoLogin?: string[];
  /** 셸 칸을 열어 명령을 돌린다 (설치, 로그인처럼 사람이 보고 답해야 하는 것) */
  onRun: (command: string, label: string) => void;
  /** 처음 열 묶음 이름 (예: "연결"). 없으면 첫 묶음 */
  startAt?: string;
  /** 배경 사진(줄인 data URL)과 그것을 바꾸는 길. null이면 사진이 없다 */
  bg: string | null;
  onBg: (data: string | null) => void;
  /** 등록된 봇과 그것을 고쳐 쓰는 길 */
  rules: Rule[];
  onRules: (next: Rule[]) => void;
  /** 봇(역할과 기억을 가진 일꾼)과 그것을 고쳐 쓰는 길 */
  crew: Bot[];
  onCrew: (next: Bot[]) => void;
  /** 조건을 기다리지 않고 지금 한 번 깨운다 */
  onWakeBot: (bot: Bot) => void;
  /** 봇이 깨서 연 세션의 지금 상태 (하는 중, 내 차례, 닫힘 …) */
  runLabel: (session: string) => string;
  onOpenRun: (session: string) => void;
};

/** under: 이 줄은 바로 위 줄에 딸린 줄이다. 들여 그리고, 위 줄이 꺼져 있으면(함수가 false) 감춘다 */
type Row = { under?: (s: { bg: boolean }) => boolean } & RowKind;
type RowKind =
  | { kind: "theme"; label: string; note: string }
  | { kind: "crew"; label: string; note: string }
  | { kind: "number"; key: Key; label: string; note: string; step: number; min: number; max: number; show: (n: number) => string }
  | { kind: "toggle"; key: Key; label: string; note: string }
  | { kind: "pick"; key: Key; label: string; note: string; options: [string, string][] }
  | { kind: "key"; key: Key; label: string; note: string }
  | { kind: "text"; key: Key; label: string; note: string; hint: string; /** Jira에서 읽은 상태 이름에서 고르게 한다 */ statuses?: boolean; /** 이 범주의 상태를 후보로 낸다 */ category?: string }
  | { kind: "account"; who: 0 | 1; label: string; note: string }
  | { kind: "github"; label: string; note: string }
  | { kind: "gitlab"; label: string; note: string }
  | { kind: "jira"; label: string; note: string }
  | { kind: "datadog"; label: string; note: string }
  | { kind: "argo"; label: string; note: string }
  | { kind: "bots"; label: string; note: string }
  | { kind: "bg"; label: string; note: string }
  | { kind: "share"; label: string; note: string }
  | { kind: "keys"; label: string; note: string };

/** 배경으로 쓸 사진을 긴 쪽 3840px(4K 화면 폭) 안으로 줄여 JPEG로 만든다. 원본을 그대로 두면 켤 때마다 수십 MB를 읽게 된다 */
const shrinkPhoto = (file: File) =>
  new Promise<string>((done, fail) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 3840 / Math.max(img.width, img.height));
      const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      done(canvas.toDataURL("image/jpeg", 0.9));
    };
    img.onerror = fail;
    img.src = URL.createObjectURL(file);
  });

/** 묶음마다 줄 몇 개. 왼쪽에서 묶음을 고르면 오른쪽에 그 줄들만 나온다 */
/** needs: 이 묶음은 그 서비스를 연결한 뒤에 쓴다. 연결이 안 돼 있으면 맨 위에 안내를 낸다 */
const SECTIONS: { id: string; title: string; hint: string; needs?: "jira" | "argo"; rows: Row[] }[] = [
  {
    id: "화면", // i18n-ok
    title: tr("화면"),
    hint: tr("보이는 것과 창"),
    rows: [
    { kind: "theme", label: tr("테마"), note: tr("화면과 터미널의 색") },
    { kind: "pick", key: "lang", label: tr("언어"), note: tr("화면 글의 언어. 바꾸면 옆에 뜨는 단추로 Julgi를 다시 켜서 적용한다. 열려 있던 세션은 그대로 이어진다"), options: [["auto", tr("시스템 따름")], ["en", "English"], ["ko", "한국어"]] }, // i18n-ok
    { kind: "number", key: "recentDays", label: tr("목록에 보이는 기간"), note: tr("이보다 오래 안 쓴 잠든 세션은 목록에서 빼고 ⌘K로만 찾는다"), step: 1, min: 1, max: 90, show: (n) => tr`${n}일` },
    { kind: "pick", key: "scriptShow", label: tr("스크립트가 돌린 세션"), note: tr("사람이 연 것이 아니라 스크립트나 SDK가 돌린 세션(claude -p 같은 것)을 목록에 어떻게 둘지 정한다. \"묶어서\"는 맨 아래 한 줄로 접어 두고, \"숨기기\"는 빼고 ⌘K로만 찾는다. 섞지 않는 동안에는 요약과 줄기 묶기 같은 Julgi의 자동 작업도 이 세션들을 건너뛴다"), options: [["group", tr("묶어서")], ["hide", tr("숨기기")], ["mix", tr("섞어서")]] },
    { under: () => config.scriptShow !== "mix", kind: "text", key: "scriptEntry", label: tr("스크립트 세션을 가리는 값"), note: tr("Claude Code는 대화 기록에 세션을 연 길(entrypoint)을 적는다. 터미널에서 열면 cli, 스크립트나 SDK가 돌리면 sdk-cli다. 그 값이 여기 적은 글로 시작하면 스크립트가 돌린 세션으로 본다. 쉼표로 여럿 적는다"), hint: "sdk" },
      { kind: "toggle", key: "triage", label: tr("할 일이 있을 때만 부르기"), note: tr("세션이 답을 끝내면 작은 모델이 마지막 답을 읽는다. 내가 정하거나 답할 것이 있으면 내 차례로 올리고 알린다. 끝냈다고 보고만 한 것은 \"보고함\"으로 조용히 두고 브리핑(⌘⇧B)에서 모아 보여 준다. 판정하지 못하면 내 차례로 올린다") },
      { kind: "number", key: "longRunMin", label: tr("오래 도는 일 알리기"), note: tr("한 번 시킨 일이 이만큼 넘게 돌고 있으면 한 번 알린다. 0이면 알리지 않는다"), step: 10, min: 0, max: 240, show: (n) => (n ? tr`${n}분` : tr("끔")) },
      { kind: "toggle", key: "morning", label: tr("돌아오면 브리핑"), note: tr("한동안 Julgi를 안 보다가 돌아오면 나를 기다리는 것, PR과 티켓에 생긴 일, 하던 일이 어디까지 왔는지, 그동안 Julgi가 한 일을 한 화면으로 보여 준다. ⌘⇧B로 언제든 연다") },
      { under: () => config.morning, kind: "number", key: "morningHours", label: tr("브리핑을 띄우는 간격"), note: tr("이만큼 넘게 안 봤을 때만 띄운다"), step: 1, min: 1, max: 72, show: (n) => tr`${n}시간` },
      { kind: "toggle", key: "notify", label: tr("알림"), note: tr("Julgi 창을 안 보고 있을 때 세션이 답을 끝내거나 확인을 물으면 macOS 알림을 띄운다") },
      { under: () => config.notify, kind: "toggle", key: "notifySound", label: tr("알림 소리"), note: tr("세션이 내 차례가 되어 알릴 때 소리를 낸다. PR, 티켓, CI 알림은 소리 없이 온다") },
      { under: () => config.notify && config.notifySound, kind: "pick", key: "notifySoundName", label: tr("소리 고르기"), note: tr("내 차례 알림에 낼 소리. macOS에 든 알림음이다"), options: [["Glass", "Glass"], ["Ping", "Ping"], ["Pop", "Pop"], ["Hero", "Hero"]] },
      { under: () => config.notify, kind: "text", key: "notifyCommand", label: tr("알림 때 돌릴 명령"), note: tr("세션이 내 차례가 되어 알릴 때 이 셸 명령도 돌린다. 제목은 $JULGI_TITLE, 내용은 $JULGI_BODY로 받는다. 폰에 알림을 보내는 도구를 여기에 잇는다. 세션 이름이 그 도구로 나간다는 점은 알고 쓴다"), hint: 'curl -s -H "Title: $JULGI_TITLE" -d "$JULGI_BODY" ntfy.sh/my-topic' },
    { kind: "toggle", key: "confirmClose", label: tr("닫기 전에 묻기"), note: tr("⌘⇧W나 ×로 세션을 재울 때 한 번 묻는다") },
    { kind: "key", key: "hotkey", label: tr("창 꺼내기 키"), note: tr("어느 앱에서든 Julgi 창을 꺼내고 다시 넣는 키. Enter를 누른 뒤 쓸 키 조합을 누른다. Backspace면 쓰지 않는다") },
    ],
  },
  {
    id: "꾸미기", // i18n-ok
    title: tr("꾸미기"),
    hint: tr("터미널의 생김새와 배경 사진"),
    rows: [
      { kind: "number", key: "termPad", label: tr("안쪽 여백"), note: tr("터미널 글자와 칸 가장자리 사이의 간격"), step: 2, min: 0, max: 32, show: (n) => `${n}px` },
      { kind: "number", key: "termLine", label: tr("줄 간격"), note: tr("터미널 줄 사이의 간격. 1.00이 글자 높이 그대로다"), step: 5, min: 100, max: 180, show: (n) => (n / 100).toFixed(2) },
      { kind: "toggle", key: "paneCards", label: tr("칸을 카드로"), note: tr("칸을 둥근 카드로 띄우고 칸 사이에 간격을 둔다. 보고 있는 칸은 파란 테두리, 나를 기다리는 칸은 주황 테두리로 알린다. 끄면 칸이 붙어 있고 윗줄로 알린다") },
      { kind: "number", key: "termScrollback", label: tr("터미널이 기억하는 줄 수"), note: tr("터미널 하나가 위로 거슬러 볼 수 있는 줄 수. 줄이면 메모리를 덜 쓴다. 세션 8개에 2만 줄이면 화면 쪽 메모리가 600MB쯤 된다. 줄여도 대화 기록은 세션에 그대로 남는다"), step: 5000, min: 5000, max: 50000, show: (n) => tr`${n.toLocaleString()}줄` },
      { kind: "pick", key: "cursorStyle", label: tr("커서 모양"), note: tr("터미널에서 글자를 치는 자리의 모양"), options: [["block", tr("네모")], ["bar", tr("세로줄")], ["underline", tr("밑줄")]] },
      { kind: "toggle", key: "cursorBlink", label: tr("커서 깜빡임"), note: tr("끄면 커서가 깜빡이지 않고 켜져 있다") },
      { kind: "number", key: "dimOthers", label: tr("안 쓰는 칸 어둡게"), note: tr("칸이 여럿일 때 지금 치고 있지 않은 칸을 이만큼 어둡게 한다. 0이면 그대로다"), step: 10, min: 0, max: 60, show: (n) => `${n}%` },
      { kind: "number", key: "winOpacity", label: tr("창 불투명도"), note: tr("100%면 지금처럼 꽉 찬 바탕이다. 낮추면 창 뒤의 바탕화면과 다른 창이 비친다. 글자는 그대로 진하다. 100%에서 처음 낮출 때는 Julgi를 다시 켜야 터미널 바탕까지 비친다"), step: 5, min: 40, max: 100, show: (n) => `${n}%` },
      { under: () => config.winOpacity < 100, kind: "toggle", key: "winBlur", label: tr("비치는 뒤쪽 흐리게"), note: tr("창을 비치게 했을 때 뒤에 보이는 것을 흐리게 뭉갠다. 끄면 뒤가 또렷하게 보인다") },
      { kind: "bg", label: tr("배경 사진"), note: tr("들어 있는 그림이나 내 사진을 터미널 칸들의 바탕에 깐다. 내 사진은 줄여서 ~/.julgi/background.txt 에 두고 밖으로 보내지 않는다. 글자는 그대로 두고 바탕에만 비치게 겹쳐 그린다") },
      { under: (s) => s.bg, kind: "number", key: "bgShow", label: tr("사진이 비치는 정도"), note: tr("클수록 사진이 진하게 보이고 글자는 읽기 어려워진다"), step: 5, min: 5, max: 80, show: (n) => `${n}%` },
      { under: (s) => s.bg, kind: "number", key: "bgBlur", label: tr("사진 흐림"), note: tr("사진을 뭉개서 글자가 더 잘 읽히게 한다. 0이면 또렷하게 둔다"), step: 2, min: 0, max: 30, show: (n) => `${n}px` },
    ],
  },
  {
    id: "세션", // i18n-ok
    title: tr("세션"),
    hint: tr("열고, 재우고, 넘기기"),
    rows: [
    { kind: "number", key: "hotTokens", label: tr("갈아타는 크기"), note: tr("이보다 큰 세션에 보낼 때는 인계 글만 들고 새 세션으로 넘어간 뒤 보낸다. 대화 한도가 200k면 150k, 1M이면 500k쯤이 맞다"), step: 50_000, min: 50_000, max: 2_000_000, show: (n) => kilo(n) },
    { kind: "toggle", key: "sessionWorktree", label: tr("새 세션은 따로 딴 폴더에서"), note: tr("⌘N이나 ⌘K로 여는 새 세션을 레포의 작업 폴더가 아니라 Julgi가 만든 워크트리(브랜치 julgi/번호)에서 연다. 같은 레포에서 여러 세션이 동시에 고쳐도 서로 엇갈리지 않는다. 줄기를 끝낼 때 고친 것이 없는 워크트리는 지운다. ⌘L로 보내 열리는 세션에는 아직 적용되지 않는다") },
    { kind: "number", key: "sleepHours", label: tr("알아서 재우기"), note: tr("이 시간 넘게 쉰 세션을 재운다. 재워도 탭과 칸 자리, 안 읽은 답은 남고, 누르면 이어진다. 지금 보이는 칸, 고정한 세션, 일하는 중이거나 뒤에서 명령이 도는 세션은 두고, 보이는 칸은 오래 쉬면 칸 머리에 \"쉼\"만 표시한다"), step: 1, min: 0, max: 48, show: (n) => (n ? tr`${n}시간` : tr("안 재움")) },
    { kind: "number", key: "memoryLimitGb", label: tr("메모리 한도"), note: tr("세션들이 쓰는 메모리 합계가 이만큼을 넘으면, 답까지 보고 10분 넘게 쉰 세션을 오래 쉰 것부터 재운다(목록의 탭은 남는다). 칸에 떠 있는 세션, 고정한 세션, 일하는 중인 세션은 건드리지 않는다"), step: 1, min: 0, max: 64, show: (n) => (n ? `${n}GB` : tr("안 씀")) },
      { kind: "toggle", key: "limitResume", label: tr("한도가 풀리면 이어 가기"), note: tr("세션이 사용 한도에 걸려 멈추면 답에 적힌 풀리는 시각을 기억해 두었다가, 그때까지 아무도 그 세션에 말하지 않았으면 \"멈춘 곳부터 이어서 해 줘\"를 보낸다. 풀린 지 하루가 지난 것은 이어 가지 않는다. 기억한 것과 이어 간 것은 ⌘Y에 남는다") },
      { kind: "toggle", key: "restartResume", label: tr("다시 켜면 이어 가기"), note: tr("Julgi가 죽거나 새 빌드로 바뀔 때는 세션이 뒤에서 계속 돌고, 다시 켜면 그대로 붙는다. 내가 Julgi를 끄거나(⌘Q) 컴퓨터가 꺼지면 일하던 세션이 끊기는데, 30분 안에 다시 켜면 그 세션들에게 \"멈춘 곳부터 이어서 해 줘\"를 보낸다. 이어 간 것은 ⌘Y에 남는다") },
      { kind: "number", key: "splitPx", label: tr("새 칸을 낼 최소 너비"), note: tr("목록에서 세션을 열 때, 칸 하나가 이만큼 넓게 나오면 옆에 새 칸을 낸다. 모자라면 지금 칸의 세션을 바꾼다. 지금 칸이 일하는 중이면 바꾸지 않고 좁더라도 옆에 낸다"), step: 40, min: 200, max: 1600, show: (n) => `${n}px` },
      { kind: "number", key: "recentWork", label: tr("최근 작업에 보이는 수"), note: tr("왼쪽 위와 폰 홈의 최근 작업에 많아야 이만큼 보인다. 일하는 중이거나 결과를 안 본 세션이 먼저 들어간다. 0이면 안 보인다"), step: 1, min: 0, max: 20, show: (n) => tr`${n}개` },
      { kind: "number", key: "maxRows", label: tr("프로젝트를 위아래로 같이 보는 수"), note: tr("한 행이 프로젝트 하나다. 왼쪽 목록의 프로젝트 이름에서 '아래에 보기'를 누르면 행이 늘어난다. 큰 모니터면 3~4행도 읽을 만하다. 1이면 늘 한 프로젝트만 본다"), step: 1, min: 1, max: 4, show: (n) => tr`${n}행` },
      { kind: "toggle", key: "listByOpen", label: tr("열린 목록을 연 순서로"), note: tr("끄면(기본) 칸 밖 세션을 내 차례 → 일하는 중 → 쉬는 것 순으로 세운다. 켜면 모두 연 순서라 ⌃1–9 번호가 안 바뀐다") },
      { kind: "toggle", key: "autoFill", label: tr("칸 알아서 관리"), note: tr("내 차례인 세션을 빈 칸에 올리고, 오래 빈 칸은 없앤다. 보고 있는 칸은 바꾸지 않는다") },
    { kind: "pick", key: "skipPermissions", label: tr("허락 묻지 않기"), note: tr("세션이 파일을 고치거나 명령을 돌릴 때 허락을 묻지 않게 띄운다(--dangerously-skip-permissions). \"내가 연 세션만\"은 Julgi가 알아서 띄운 세션(일감, 스킬 만들기, 폰이나 다른 세션이 던진 일)은 그대로 묻게 둔다. 이미 떠 있는 세션은 다시 열어야 바뀐다"), options: [["off", tr("묻는다")], ["mine", tr("내가 연 세션만")], ["all", tr("전부")]] },
    { kind: "pick", key: "autoAllow", label: tr("간단한 허락은 대신 답하기"), note: tr("늘 허락하는 종류의 명령은 묻지 않고 넘겨서 내 차례에 올라오는 일을 줄인다. \"살펴보기\"는 아무것도 바꾸지 않는 명령(git status, git diff, ls, gh pr view 같은 것)이고, \"시험과 빌드까지\"는 거기에 npm test, cargo test, pytest 같은 것을 더한다. 파일을 고치거나 지우는 일은 그대로 묻는다. 새로 여는 세션부터 적용된다"), options: [["off", tr("끔")], ["look", tr("살펴보기")], ["check", tr("시험과 빌드까지")]] },
    { kind: "text", key: "allowRules", label: tr("더 묻지 않을 명령"), note: tr("위 목록에 없는 명령을 쉼표로 적는다. 적은 글로 시작하는 명령은 묻지 않는다. 규칙 모양(Bash(…), Read(…))으로 적어도 된다"), hint: "docker ps, make lint" },
    { kind: "text", key: "defaultDir", label: tr("기본 폴더"), note: tr("레포가 드러나지 않는 일을 여는 폴더"), hint: tr("비우면 ~/julgi") },
    { kind: "text", key: "editor", label: tr("파일을 여는 앱"), note: tr("터미널에서 ⌘ 클릭한 파일은 Julgi 안에서 펴 본다. 거기서 \"밖에서 열기\"를 누르거나 글이 아닌 파일(그림 등)이면 이 앱으로 연다. 응용 프로그램 폴더에 보이는 이름 그대로 적는다. 그 앱이 없으면 macOS가 정한 앱으로 연다"), hint: tr("비우면 macOS가 정한 앱 · 예: Visual Studio Code") },
    { kind: "text", key: "saveCommand", label: tr("⌘S가 보내는 말"), note: tr("⌘S를 누르면 지금 세션에 이 말을 보낸다"), hint: tr("예: /commit") },
    ],
  },
  {
    id: "에이전트", // i18n-ok
    title: tr("에이전트"),
    hint: tr("Claude Code와 Codex"),
    rows: [
      { kind: "account", who: 0, label: tr("Claude 계정"), note: tr("Claude Code가 로그인한 계정. ~/.claude.json 에서 읽는다") },
      { kind: "account", who: 1, label: tr("Codex 계정"), note: tr("Codex CLI가 로그인한 계정. ~/.codex/auth.json 의 신원 정보에서 이메일과 요금제만 읽고, 로그인 토큰은 건드리지 않는다") },
      { kind: "toggle", key: "usage", label: tr("Claude 사용량 보기"), note: tr("아래 상태 줄에 5시간 창과 주간 한도를 얼마나 썼는지 보여 준다. 켜면 Claude Code의 로그인 토큰을 키체인에서 읽어 Anthropic의 사용량 주소에만 보낸다(처음에 키체인이 허락을 묻는다). 문서에 없는 주소라 어느 날 안 나올 수 있다") },
      { kind: "number", key: "voiceEnterWords", label: tr("받아쓰기 뒤 Enter 대신 누르기"), note: tr("Claude Code 받아쓰기(Space 꾹)는 세 단어보다 짧은 말을 안 보낸다. 떼고도 안 보냈으면 입력 칸의 글이 이 단어 수 이상일 때 Julgi가 Enter를 누른다. 0이면 끔"), step: 1, min: 0, max: 5, show: (n) => (n ? tr`${n}단어부터` : tr("끔")) },
      { kind: "number", key: "voiceEnterMs", label: tr("받아쓰기 뒤 기다리는 시간"), note: tr("Space를 떼고 이만큼 기다린 뒤에 본다. 받아쓴 글이 반쯤 들어간 채 보내지면 늘린다"), step: 250, min: 500, max: 5000, show: (n) => `${(n / 1000).toFixed(2).replace(/0$/, "")}s` },
      { kind: "toggle", key: "autoResume", label: tr("다시 띄울 때 \"이어서 할까\"에 대신 답하기"), note: tr("오래 쉰 큰 세션을 다시 띄우면 Claude Code가 이어서 할지 새로 시작할지 묻는다. 켜 두면 이어 간다고 대신 답한다. 큰 세션을 이어 가면 다음 말을 보낼 때 사용량이 그만큼 든다") },
      { kind: "toggle", key: "codexUsage", label: tr("Codex 사용량 보기"), note: tr("아래 상태 줄의 Claude 사용량 옆에 Codex의 5시간 창과 주간 한도를 보여 준다. Codex CLI가 이 맥의 대화 기록(~/.codex/sessions)에 적어 둔 마지막 값을 읽을 뿐이라 네트워크도 로그인도 쓰지 않는다. Codex를 마지막으로 쓴 때의 값이고, Codex를 안 쓰면 아무것도 안 보인다") },
    ],
  },
  {
    id: "알아서 하는 일", // i18n-ok
    title: tr("알아서 하는 일"),
    hint: tr("끄면 그 일만 멈춘다"),
    rows: [
    { kind: "toggle", key: "summarize", label: tr("요약과 이름 짓기"), note: tr("쉬는 세션을 작은 모델로 요약하고 알아볼 이름을 붙인다. 보낼 곳을 고를 때 이 요약을 읽는다") },
    { kind: "toggle", key: "judgeMerges", label: tr("같은 일 알아서 합치기"), note: tr("두 세션이 같은 일이라고 모델이 판정하면 묻지 않고 한 줄기로 묶는다") },
    { kind: "toggle", key: "brain", label: tr("브레인"), note: tr("줄기 기억에서 일이 끝나도 남길 것(결정, 함정, 사실)을 추려 담고, 새 일을 열 때 관련된 것을 붙인다. ⌘G에서 본다") },
    { kind: "toggle", key: "autoLead", label: tr("알아서 조율하기"), note: tr("⌘L로 던진 일이 레포 두 곳 넘게 걸치면 새 세션을 조율자로 세운다. 조율자는 일감으로 나눠 레포마다 다른 세션에 맡기고 결과를 모은다") },
    { under: () => config.autoLead, kind: "toggle", key: "taskWorktree", label: tr("일감은 따로 딴 폴더에서"), note: tr("일감을 맡은 세션은 레포의 작업 폴더가 아니라 Julgi가 만든 워크트리(브랜치 julgi/일감번호)에서 일한다. 고친 것이 없으면 끝난 뒤 지운다") },
    { kind: "toggle", key: "growSkills", label: tr("스킬 알아서 만들고 가꾸기"), note: tr("되풀이해서 시킨 일은 스킬로 만들고(한 주에 하나), 자주 쓰는 내 스킬은 쓰인 기록에 비추어 다듬는다(한 주에 하나, 옛 글은 ~/.julgi/skill-history에 남는다). 링크로 건 스킬과 레포의 스킬은 건드리지 않는다") },
    ],
  },
  {
    id: "봇", // i18n-ok
    title: tr("봇"),
    hint: tr("역할과 기억을 가진 일꾼. 깨우는 일이 생기면 그 역할로 세션을 연다"),
    rows: [
      { kind: "crew", label: tr("내 봇"), note: tr("봇 하나는 역할, 깨우는 일, 기억이다. 깨우는 일(정한 시간, 티켓 소식, 리뷰 요청, 바깥 이벤트)이 생기면 Julgi가 그 봇의 역할과 지난 기억을 실어 새 세션을 열고, 세션은 끝내기 전에 기억을 고쳐 적는다. 물을 것이 생기면 여느 세션처럼 내 차례(⌘J)에 올라온다. 하루 상한을 넘으면 그날은 더 깨지 않고, 같은 일로 두 번 깨지 않는다. 깬 것은 ⌘Y에 \"봇\"으로 남는다. 바깥 도구는 터미널에서 ~/.julgi/bin/julgi event <이름> \"제목\" 으로 일을 넣는다") },
    ],
  },
  {
    id: "규칙", // i18n-ok
    title: tr("대신 답하기"),
    hint: tr("세션이 답을 끝냈을 때 정해 둔 상황이면 대신 답한다"),
    rows: [
      { kind: "bots", label: tr("대신 답하기 규칙"), note: tr("규칙 하나는 \"이런 상황이면 이 말을 보낸다\"이다. 세션이 답을 끝내면 작은 모델이 그 답을 읽고, 켜 둔 규칙의 상황에 꼭 들어맞을 때만 그 규칙의 말을 세션에 대신 보낸다. 여러 안 가운데 고르라는 물음, 내가 줄 정보를 기다리는 물음, 푸시·머지·배포·삭제처럼 되돌리기 어려운 일을 묻는 물음에는 어느 규칙도 답하지 않는다. 한 세션에 연달아 세 번까지만 보내고, 보낸 것은 ⌘Y에 \"대신 답함\"으로 남는다. \"할 일이 있을 때만 부르기\"가 켜져 있어야 한다") },
    ],
  },
  {
    id: "코드 검토", // i18n-ok
    title: tr("코드 검토"),
    hint: tr("세션이 고친 코드를 읽어 주는 것"),
    rows: [
    { kind: "toggle", key: "brief", label: tr("바뀐 것 브리핑"), note: tr("세션이 코드를 고치면 무엇을 왜 바꿨는지, 파일별로 한 줄, 눈여겨볼 곳을 요약해 둔다. ⌘I와 \"바뀐 것 보기\"에 나온다") },
    { under: () => config.brief, kind: "toggle", key: "check", label: tr("내가 보기 전에 걸러 읽기"), note: tr("브리핑 뒤에 더 큰 모델이 세션의 설명 없이 변경만 읽고, 틀렸거나 틀릴 수 있는 곳을 짚는다(버그·위험·의문). ⌘E 위쪽에 나오고 한 번에 세션에 넘겨 확인시킬 수 있다. 15줄이 안 되는 변경에는 하지 않는다") },
    ],
  },
  {
    id: "점검과 모델", // i18n-ok
    title: tr("점검과 모델"),
    hint: tr("언제 정리하고, 판단에 무엇을 쓰나"),
    rows: [
    { kind: "number", key: "reviewHour", label: tr("점검 시각"), note: tr("매일 이 시각에 세션 정리와 스킬 후보 찾기를 한다. 그때 Julgi나 맥이 꺼져 있었으면 다음에 켰을 때 돈다"), step: 1, min: 0, max: 23, show: (n) => (n < 12 ? tr`오전 ${n}시` : n === 12 ? tr("낮 12시") : tr`오후 ${n - 12}시`) },
    { kind: "number", key: "reviewDay", label: tr("매주 점검 요일"), note: tr("이 요일의 점검은 세션 전부를 보고 브레인 정리, 스킬 다듬기, 지도 다시 그리기까지 한다"), step: 1, min: 0, max: 6, show: (n) => [tr("일요일"), tr("월요일"), tr("화요일"), tr("수요일"), tr("목요일"), tr("금요일"), tr("토요일")][n] },
    { kind: "pick", key: "thinking", label: tr("판단 모델"), note: tr("가볍게: 전부 Haiku. 맞춰서: 요약은 Haiku, 보낼 곳·합치기·브레인 담기는 Sonnet, 주간 점검은 Opus. 깊게: 한 단계씩 더 큰 모델"), options: [["light", tr("가볍게")], ["balanced", tr("맞춰서")], ["deep", tr("깊게")]] },
    ],
  },
  {
    id: "지도", // i18n-ok
    title: tr("지도"),
    hint: tr("레포를 찾아가게 하는 것"),
    rows: [
    { kind: "text", key: "mapRoot", label: tr("레포가 모여 있는 폴더"), note: tr("그 바로 아래의 git 레포를 전부 지도에 넣고, 세션이 읽을 수 있게 연다. 쉼표로 여럿. 바꾼 뒤 ⌘G의 지도 탭에서 다시 그린다"), hint: tr("예: ~/code · 비우면 Julgi가 고른다") },
    { kind: "toggle", key: "mapFetch", label: tr("지도 그릴 때 최신으로 받기"), note: tr("지도를 그리기 전에 레포마다 원격에서 받아 온다. 고친 파일이 없고 기본 브랜치에 있는 레포만 앞으로 당기고, 작업 중인 레포는 건드리지 않는다") },
    ],
  },
  {
    id: "연결", // i18n-ok
    title: tr("연결"),
    hint: "GitHub · GitLab · Jira · Datadog · Argo CD",
    // 여기는 계정만 둔다. 연결한 뒤의 동작은 아래 묶음들(PR·CI, 티켓, 배포)에 있다
    rows: [
      { kind: "github", label: "GitHub", note: tr("연결하면 PR을 Julgi 안에서 본다. 터미널의 PR 링크를 ⌘ 클릭하거나 ⌘K에서 #번호를 친다. 로그인은 gh(GitHub CLI)가 하고 토큰도 gh가 키체인에 둔다. Julgi는 토큰을 보지 않는다") },
      { kind: "gitlab", label: "GitLab", note: tr("연결하면 MR도 PR과 똑같이 본다(PR 화면, 작업 페이지, 알림). 로그인은 glab(GitLab CLI)이 하고 토큰도 glab이 둔다. 회사 GitLab이면 glab auth login에서 그 호스트를 고른다") },
      { kind: "jira", label: "Jira", note: tr("연결하면 티켓을 Julgi 안에서 보고, 티켓으로 일을 시작하고, 상태를 옮긴다. 토큰은 macOS 키체인에만 둔다(Cloud는 id.atlassian.com에서 만든 API 토큰, Server/DC는 개인 액세스 토큰)") },
      { kind: "datadog", label: "Datadog", note: tr("울리는 모니터(Alert, Warn)를 알림과 내 차례(⌘J)에 올리고, 고르면 세션에 조사를 맡긴다. 읽기만 한다. API 키와 Application 키(monitors_read 권한)는 macOS 키체인에만 둔다") },
      { kind: "argo", label: "Argo CD", note: tr("레포에 이어진 앱의 sync와 health를 본다. 읽기만 한다. 로그인은 argocd CLI가 하고(argocd login <서버>) 토큰도 argocd가 갖는다. Julgi는 토큰을 보지 않는다") },
    ],
  },
  {
    id: "PR", // i18n-ok
    title: "PR · CI",
    hint: tr("챙길 PR과 CI, 확인 주기"),
    rows: [
      { kind: "pick", key: "prWatch", label: tr("챙길 PR"), note: tr("정한 주기마다 PR을 보고 CI가 깨지거나 남이 코멘트를 달거나 리뷰를 받거나 머지되면 알린다. 세션이 올린 PR은 그 세션을 내 차례로 올리고, 나머지 내 PR은 ⌘J의 \"내 PR\"에 넣는다"), options: [["mine", tr("내 PR 전부")], ["session", tr("세션이 올린 PR만")], ["off", tr("끔")]] },
      { under: () => config.prWatch !== "off", kind: "number", key: "prEveryMin", label: tr("PR 확인 주기"), note: tr("세션 줄의 PR과 내 PR을 이만큼마다 본다. 짧을수록 알림이 빨리 온다"), step: 1, min: 1, max: 30, show: (n) => tr`${n}분` },
      { under: () => config.prWatch !== "off", kind: "toggle", key: "wakeOnPr", label: tr("잠든 세션 깨우기"), note: tr("최근 세션이 남긴 PR은 세션이 잠들어 있어도 챙긴다. 켜면 그 PR에 일이 생길 때 세션을 바로 깨워 둔다(세션 하나가 메모리를 0.3–1GB 쓴다). 끄면 알리고 ⌘J의 내 차례에 올려 두기만 하고, 고르면 그때 깨운다") },
      { under: () => config.prWatch !== "off", kind: "toggle", key: "autoFixCi", label: tr("CI가 깨지면 고치게 하기"), note: tr("세션이 올린 PR의 CI가 깨지면 묻지 않고 그 세션에 원인을 찾아 고치라고 보낸다. 보낸 것은 ⌘Y에 \"대신 답함\"으로 남는다. 한 PR에 연달아 두 번까지 하고, 그래도 깨지거나 세션이 내 답을 기다리는 중이면 내 차례로 올린다") },
      { kind: "toggle", key: "reviewAsks", label: tr("리뷰 요청"), note: tr("정한 주기마다 나한테 리뷰를 부탁한 PR을 보고 ⌘J의 \"리뷰 요청\"에 넣는다. 새로 오면 알린다") },
      { under: () => config.reviewAsks, kind: "number", key: "askEveryMin", label: tr("리뷰 요청 확인 주기"), note: tr("나한테 온 리뷰 요청을 이만큼마다 본다"), step: 1, min: 1, max: 60, show: (n) => tr`${n}분` },
      { kind: "toggle", key: "refreshOnFocus", label: tr("돌아오면 바로 보기"), note: tr("다른 앱에 있다 Julgi 창으로 돌아오면 PR과 리뷰 요청을 기다리지 않고 바로 다시 본다") },
      { kind: "number", key: "prViewRefreshSec", label: tr("PR 화면 새로 읽기"), note: tr("PR 화면을 열어 둔 동안 이만큼마다 새로 읽어 남이 단 코멘트와 CI를 들인다. 끄면 r을 누를 때만 읽는다"), step: 10, min: 0, max: 300, show: (n) => (n ? tr`${n}초` : tr("끔")) },
      { kind: "toggle", key: "ciWatch", label: tr("내가 돌린 CI 실행 보기"), note: tr("열려 있거나 최근에 쓴 세션의 레포에서 내가 돌린 CI를 읽어 ⌘U의 \"실행\"에 모은다. 끝나면 알리고, 깨진 것은 ⌘J에 올린다. gh와 glab으로 읽는다") },
    ],
  },
  {
    id: "티켓", // i18n-ok
    title: tr("티켓"),
    hint: "Jira",
    needs: "jira",
    rows: [
      { kind: "pick", key: "jiraWatch", label: tr("챙길 티켓"), note: tr("정한 주기마다 내게 배정된 티켓을 보고 새로 배정되거나 상태가 바뀌거나 남이 코멘트를 달면 알리고 ⌘J에 넣는다"), options: [["mine", tr("내게 배정된 것")], ["off", tr("끔")]] },
      { under: () => config.jiraWatch !== "off", kind: "number", key: "jiraEveryMin", label: tr("티켓 확인 주기"), note: tr("내 티켓을 이만큼마다 본다"), step: 1, min: 1, max: 60, show: (n) => tr`${n}분` },
      { kind: "text", key: "jiraStartTransition", label: tr("시작할 때 옮길 상태"), note: tr("이 티켓으로 시작할 때 이 상태로 옮길지 묻는다. 비우면 묻지 않는다. Jira가 연결돼 있으면 그 Jira의 상태 이름에서 고른다"), hint: "In Progress", statuses: true, category: "indeterminate" },
      { kind: "text", key: "jiraPrTransition", label: tr("PR 올리면 옮길 상태"), note: tr("티켓과 이어진 세션이 PR을 올리면 이 상태로 옮길지 묻는다"), hint: "In Review", statuses: true, category: "indeterminate" },
      { kind: "text", key: "jiraMergeTransition", label: tr("머지되면 옮길 상태"), note: tr("그 PR이 머지되면 이 상태로 옮길지 묻는다"), hint: "Done", statuses: true, category: "done" },
      { kind: "text", key: "jiraQuiet", label: tr("조용히 받을 Jira 작성자"), note: tr("이 사람들의 댓글만 달렸으면 알리지 않고 ⌘J에도 올리지 않는다. 봇 계정은 적지 않아도 조용히 받는다"), hint: "Automation for Jira, deploy-bot" },
      { kind: "text", key: "jiraRepos", label: tr("프로젝트 키 → 레포"), note: tr("이 티켓으로 시작할 때 고를 레포. 시작 창에서 고르면 저절로 채운다"), hint: "ABC=acme-api, OPS=acme-infra" },
      { kind: "number", key: "bugParallel", label: tr("버그를 한꺼번에 맡길 때 동시에 돌릴 수"), note: tr("작업 페이지에서 버그를 전부 맡기면 이만큼씩 진단 세션을 띄우고, 하나가 답을 끝내면 다음 것을 시작한다"), step: 1, min: 1, max: 8, show: (n) => tr`${n}개` },
    ],
  },
  {
    id: "배포", // i18n-ok
    title: tr("배포"),
    hint: "Argo CD",
    needs: "argo",
    rows: [
      { kind: "text", key: "sqlEnvs", label: tr("SQL 장부의 환경"), note: tr("SQL을 사람이 환경마다 돌리는 레포의 장부(⌘U → CI·배포 → SQL)에서 칸으로 쓸 환경 이름. 돌릴 차례대로 쉼표로 적는다. Argo CD가 그 레포에 이어 둔 환경은 뒤에 붙는다"), hint: "int, stage, prod" },
      { kind: "toggle", key: "argoWatch", label: tr("Argo CD 배포 상태 보기"), note: tr("열려 있거나 최근에 쓴 세션의 레포에 이어진 앱을 ⌘U의 \"배포\"에 모으고, 나빠지면 알린다") },
      { under: () => config.argoWatch, kind: "text", key: "argoApps", label: tr("레포 → Argo CD 앱"), note: tr("앱을 레포에 직접 잇는다. 적어 두면 소스나 이미지 이름으로 잇는 기본 판정보다 먼저다. 앱 이름 패턴에 *를 쓰거나 /정규식/으로 적고, 쉼표로 여럿을 적는다"), hint: "acme-api=acme-api-*, acme-shop=/^shop-(dev|prod)$/" },
      { under: () => config.argoWatch, kind: "text", key: "argoEnvLabel", label: tr("환경 이름으로 쓸 라벨"), note: tr("비우면 앱의 env, environment 라벨, 없으면 네임스페이스, 그것도 없으면 클러스터 이름을 쓴다"), hint: "tier" },
      { under: () => config.argoWatch, kind: "text", key: "argoTagCommit", label: tr("이미지 태그 → 커밋"), note: tr("태그에서 커밋을 꺼낼 정규식. 캡처 그룹 1이 커밋이다. 비우면 태그 안의 16진수 조각을 git으로 확인해서 찾는다"), hint: "^[0-9]+\\.([0-9a-f]+)$" },
      { under: () => config.argoWatch, kind: "text", key: "argoTagParam", label: tr("이미지 태그 파라미터 이름"), note: tr("배포 이력에서 그 배포의 이미지 태그를 찾을 때, 태그를 담은 Helm 파라미터(또는 values의 키) 이름을 가리는 정규식. 비우면 image.tag처럼 마지막 마디가 tag인 이름을 본다"), hint: "(^|\\.)(tag|version)$" },
      { under: () => config.argoWatch, kind: "number", key: "argoLagMin", label: tr("OutOfSync가 이만큼 이어지면 알리기"), note: tr("배포가 어긋난 채로 이 시간이 넘으면 한 번 알린다. 0이면 알리지 않는다"), step: 5, min: 0, max: 120, show: (n) => (n ? tr`${n}분` : tr("끔")) },
    ],
  },
  {
    id: "밖에서", // i18n-ok
    title: tr("밖에서"),
    hint: tr("폰으로 보기"),
    rows: [
    { kind: "toggle", key: "remote", label: tr("폰에서 보기"), note: tr("Tailscale 망 안에서만 열리는 작은 웹 화면을 띄운다. 폰에서 내 차례인 세션에 답하고 새 일을 던진다. 켜면 아래에 주소가 나온다(누르면 복사). 주소에 든 토큰을 아는 기기만 들어온다") },
    ],
  },
  {
    id: "설정 파일", // i18n-ok
    title: tr("설정 파일"),
    hint: tr("어디에 있고, 어떻게 나누나"),
    rows: [
      { kind: "share", label: tr("내 설정 내보내기와 가져오기"), note: tr("설정은 전부 ~/.julgi 아래의 글 파일이다. config.json 에는 기본값에서 바꾼 것만 적히고, 대신 답하기 규칙은 rules.json 에, 봇은 bots/ 에, 배경 사진은 background.txt 에 있다. 이 폴더를 그대로 옮기거나 dotfiles 로 관리해도 된다. 내보내기는 내가 기본값에서 바꾼 것 가운데 남과 나눌 수 있는 것만 한 파일(julgi-setup.json)로 모은다: 생김새, 일하는 방식, 내가 만든 대신 답하기 규칙. 내 컴퓨터와 회사에 딸린 것(폴더, 연결, 티켓과 배포 설정)과 허락을 푸는 설정은 넣지 않는다. 가져올 때 규칙은 꺼진 채로 들어온다") },
    ],
  },
];
// 단축키는 고칠 값이 아니라 보는 것이다. 도움말(⌘/)과 같은 목록을 쓴다
SECTIONS.push({ id: "keys", title: tr("단축키"), hint: tr("⌘/로도 본다"), rows: [...CORE, ...MORE].map(([label, note]) => ({ kind: "keys" as const, label, note })) });
const ROWS: Row[] = SECTIONS.flatMap((sec) => sec.rows);
/** 줄 번호 → 그 줄이 든 묶음 번호 */
const SECTION_OF: number[] = SECTIONS.flatMap((sec, n) => sec.rows.map(() => n));
/** 묶음 번호 → 그 묶음의 첫 줄 번호 */
const FIRST_OF: number[] = SECTIONS.map((_, n) => SECTION_OF.indexOf(n));
/** 왼쪽 목록의 큰 갈래. 묶음(SECTIONS)의 순서는 이 순서와 같아야 한다 */
// 묶음의 이름표(id)는 저장되지 않는 안쪽 이름이다 i18n-off
const NAV: { title: string; ids: string[] }[] = [
  { title: tr("기본"), ids: ["화면", "꾸미기", "세션", "에이전트"] },
  { title: tr("Julgi가 하는 일"), ids: ["알아서 하는 일", "봇", "규칙", "코드 검토", "점검과 모델", "지도"] },
  { title: tr("밖의 서비스"), ids: ["연결", "PR", "티켓", "배포"] },
  { title: tr("그 밖"), ids: ["밖에서", "설정 파일", "keys"] },
];
// i18n-on
/** 계정을 연결하는 묶음의 자리 */
const CONNECT = SECTIONS.findIndex((sec) => sec.id === "연결"); // i18n-ok

/** 주소를 QR 그림(SVG)으로. 폰으로 옮길 때 찍는다 */
const qrSvg = (text: string) => {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
};
/** "ctrl+super+KeyJ"를 ⌃⌘J로 보여 준다 */
const showKey = (combo: string) =>
  combo
    .split("+")
    .filter(Boolean)
    .map((part) => ({ ctrl: "⌃", alt: "⌥", shift: "⇧", super: "⌘", cmd: "⌘" })[part.toLowerCase()] ?? part.replace(/^Key|^Digit/, ""))
    .join("");

/** 설정 (⌘,). 바꾸는 즉시 적용되고 ~/.julgi/config.json에 남는다 */
/** 깨우는 일의 종류를 화면에 부르는 이름 */
export const SOURCE_NAMES: Record<string, string> = { time: tr("정한 시간"), ticket: tr("티켓 소식"), review: tr("리뷰 요청"), event: tr("바깥 이벤트") };

export default function Settings({ onChange, onClose, remoteUrl, onConnect, onConnectLab, argoLogin = [], onRun, startAt, rules, onRules, crew, onCrew, onWakeBot, runLabel, onOpenRun, bg, onBg }: Props) {
  // 폰에서 보기 주소(토큰까지). 다른 맥의 스페이스 칸에 붙여 넣는다
  const [copied, setCopied] = useState(false);
  const copyRemote = () =>
    void navigator.clipboard.writeText(remoteUrl?.match(/https?:\S+/)?.[0]?.replace(/\)$/, "") ?? remoteUrl ?? "").then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), () => {});
  const [at, setAt] = useState(() => Math.max(0, FIRST_OF[SECTIONS.findIndex((s) => s.id === startAt)] ?? 0));
  // Jira가 연결돼 있으면 그 Jira의 상태 이름을 읽어 "옮길 상태" 칸에서 고르게 한다. 워크플로가 프로젝트마다 달라서
  // 목록은 전체 상태이고, 실제로 옮길 수 있는지는 그 티켓의 지금 상태에 달려 있다
  const [statuses, setStatuses] = useState<{ name: string; category: string }[]>([]);
  // 봇: 얼굴을 고르는 중인 봇, 그리고 이 로그인으로 쓸 수 있는 모델들 (봇 탭을 처음 열 때 한 번 읽는다)
  const [facing, setFaceOf] = useState("");
  const [models, setModels] = useState<[string, string][]>([]);
  const onRulesTab = SECTIONS[SECTION_OF[at]]?.id === "규칙"; // i18n-ok
  useEffect(() => {
    if (onRulesTab && !models.length) void invoke<[string, string][]>("claude_models").then(setModels, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onRulesTab]);
  useEffect(() => {
    if (!config.jiraSite) return setStatuses([]);
    void invoke<{ name: string; category: string }[]>("jira_statuses", { conn: { site: config.jiraSite, email: config.jiraEmail, kind: config.jiraKind } }).then(setStatuses, () => setStatuses([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.jiraSite]);
  // gh가 있는가, 누구로 로그인했는가. undefined면 아직 보는 중
  const [gh, setGh] = useState<[boolean, string] | undefined>(undefined);
  useEffect(() => void invoke<[boolean, string]>("gh_status").then(setGh, () => setGh([false, ""])), []);
  const [lab, setLab] = useState<[boolean, string] | undefined>(undefined);
  // argocd가 있는가, 로그인해 둔 서버들. undefined면 아직 보는 중
  const [argo, setArgo] = useState<{ installed: boolean; contexts: { name: string; server: string; current: boolean }[] } | undefined>(undefined);
  useEffect(() => void invoke<NonNullable<typeof argo>>("argo_status").then(setArgo, () => setArgo({ installed: false, contexts: [] })), []);
  const [argoServer, setArgoServer] = useState("");
  const [argoSso, setArgoSso] = useState(true);
  const [argoAdd, setArgoAdd] = useState(false); // 연결된 서버가 있어도 다른 서버를 더 붙이려고 폼을 폈다
  // Jira: 연결돼 있으면 표시 이름, 아니면 입력 칸
  const [jira, setJira] = useState<{ name?: string; error?: string; busy?: boolean }>({});
  const [jiraForm, setJiraForm] = useState({ site: config.jiraSite || "https://", email: config.jiraEmail, token: "", kind: config.jiraKind || "cloud" });
  useEffect(() => {
    if (!config.jiraSite) return;
    void invoke<string>("jira_me", { conn: { site: config.jiraSite, email: config.jiraEmail, kind: config.jiraKind } }).then(
      (name) => setJira({ name }),
      (e) => setJira({ error: String(e) }),
    );
  }, []);
  const connectJira = () => {
    setJira({ busy: true });
    const site = jiraForm.site.trim().replace(/\/+$/, "");
    void invoke<string>("jira_connect", { site, email: jiraForm.email.trim(), token: jiraForm.token, kind: jiraForm.kind }).then(
      (name) => {
        set("jiraSite", site);
        set("jiraEmail", jiraForm.email.trim());
        set("jiraKind", jiraForm.kind);
        setJiraForm((f) => ({ ...f, token: "" }));
        setJira({ name });
      },
      (e) => setJira({ error: String(e) }),
    );
  };
  // Datadog: 연결돼 있으면 사이트, 아니면 입력 칸
  const [dd, setDd] = useState<{ error?: string; busy?: boolean }>({});
  const [ddForm, setDdForm] = useState({ site: config.datadogSite || "datadoghq.com", api: "", app: "" });
  const connectDd = () => {
    setDd({ busy: true });
    void invoke("dd_connect", { site: ddForm.site, apiKey: ddForm.api, appKey: ddForm.app }).then(
      () => (set("datadogSite", ddForm.site), setDdForm((f) => ({ ...f, api: "", app: "" })), setDd({})),
      (e) => setDd({ error: String(e) }),
    );
  };
  const disconnectDd = () => {
    void invoke("dd_disconnect", { site: config.datadogSite });
    set("datadogSite", "");
  };
  const disconnectJira = () => {
    void invoke("jira_disconnect", { site: config.jiraSite });
    set("jiraSite", "");
    setJira({});
  };
  useEffect(() => void invoke<[boolean, string]>("glab_status").then(setLab, () => setLab([false, ""])), []);
  const [taking, setTaking] = useState(false); // 키 조합을 받는 중
  const [, redraw] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  useEffect(() => void box.current?.querySelector(".set-row.on")?.scrollIntoView({ block: "nearest" }), [at]);

  const set = (key: Key, value: string | number | boolean) => {
    onChange(key, value);
    redraw((n) => n + 1);
  };
  /** ←→: 테마는 옆 것으로, 숫자는 한 칸씩, 켜고 끄는 것은 뒤집는다 */
  const nudge = (row: Row, dir: number) => {
    if (row.kind === "theme") {
      const i = Math.max(0, THEMES.findIndex((t) => t.id === config.theme));
      set("theme", THEMES[(i + dir + THEMES.length) % THEMES.length].id);
    } else if (row.kind === "number") set(row.key, Math.min(row.max, Math.max(row.min, (config[row.key] as number) + dir * row.step)));
    else if (row.kind === "toggle") set(row.key, !config[row.key]);
    else if (row.kind === "pick") {
      const i = Math.max(0, row.options.findIndex(([value]) => value === config[row.key]));
      set(row.key, row.options[(i + dir + row.options.length) % row.options.length][0]);
    }
  };

  /** 딸린 줄은 위 줄이 켜져 있을 때만 보인다 */
  const shown = (i: number) => ROWS[i].under?.({ bg: !!bg }) ?? true;
  // 내보내기와 가져오기: 나눌 수 있는 값만 다룬다
  const [shareNote, setShareNote] = useState("");
  const [accounts, setAccounts] = useState<[Account | null, Account | null]>([null, null]);
  useEffect(() => void invoke<[Account | null, Account | null]>("accounts").then(setAccounts, () => {}), []);
  const [incoming, setIncoming] = useState<{ values: [Key, string | number | boolean][]; bots: Rule[] } | null>(null);
  const exportSetup = async () => {
    const text = JSON.stringify(setupOf(config, rules, DEFAULTS, DEFAULT_RULES), null, 1);
    const path = await invoke<string>("data_write", { name: "share/julgi-setup.json", text }).catch(() => "");
    await navigator.clipboard.writeText(text).catch(() => {});
    setShareNote(path ? tr`${path.replace(/^\/Users\/[^/]+/, "~")} 에 썼고, 클립보드에도 복사했다` : tr("클립보드에 복사했다"));
  };
  const readSetup = (text: string) => {
    const found = setupDiff(text, config, rules);
    setShareNote(found ? "" : tr("Julgi 설정 파일이 아니다"));
    setIncoming(found);
  };
  const applySetup = () => {
    if (!incoming) return;
    for (const [key, value] of incoming.values) onChange(key, value);
    if (incoming.bots.length) onRules([...rules, ...incoming.bots]);
    setShareNote(tr`값 ${incoming.values.length}개를 바꾸고 규칙 ${incoming.bots.length}개를 더했다`);
    setIncoming(null);
  };
  const onKey = (e: React.KeyboardEvent) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const row = ROWS[at];
    // Tab: 다음 묶음의 첫 줄로 (⇧Tab은 앞 묶음)
    if (e.key === "Tab" && !taking) {
      e.preventDefault();
      box.current?.focus();
      return setAt(FIRST_OF[(SECTION_OF[at] + (e.shiftKey ? SECTIONS.length - 1 : 1)) % SECTIONS.length]);
    }
    if (taking && row.kind === "key") {
      // 조합 키만 누른 동안은 기다린다. 글자 키가 같이 눌리면 그 조합으로 정한다
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") return setTaking(false);
      if (e.key === "Backspace") return setTaking(false), set(row.key, "");
      if (["Meta", "Control", "Alt", "Shift"].includes(e.key)) return;
      const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "super"].filter(Boolean);
      // 조합 키 없이 글자만으로는 정하지 않는다. 평소 타자가 전부 걸린다
      if (!mods.length) return;
      setTaking(false);
      return set(row.key, [...mods, e.code].join("+"));
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      // 감춰진 줄(위 줄이 꺼져 있는 딸린 줄)은 건너뛴다
      let next = at;
      do next = (next + (e.key === "ArrowDown" ? 1 : -1) + ROWS.length) % ROWS.length;
      while (!shown(next) && next !== at);
      setAt(next);
      if (typing) box.current?.focus();
    } else if (typing) {
      if (e.key === "Enter") box.current?.focus();
      else return;
    } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") nudge(row, e.key === "ArrowRight" ? 1 : -1);
    else if (e.key === "Enter" || e.key === " ") {
      if (row.kind === "key") setTaking(true);
      else if (row.kind === "text") box.current?.querySelector<HTMLInputElement>(".set-row.on input")?.focus();
      else if (row.kind === "toggle") nudge(row, 1);
      else if (row.kind === "github") onConnect();
      else if (row.kind === "gitlab") onConnectLab();
      else onClose();
    } else return;
    e.preventDefault();
  };

  return (
    <div className="pal-back panel" onMouseDown={onClose}>
      <div className="pal settings" ref={box} tabIndex={-1} onKeyDown={onKey} onMouseDown={(e) => e.stopPropagation()}>
        <div className="set-body">
          <nav className="set-nav">
            <div className="set-title">{tr("설정")}</div>
            {/* 묶음을 다시 큰 갈래로 묶는다. 갈래의 첫 묶음 앞에 제목을 단다 */}
            {SECTIONS.map((sec, n) => (
              <Fragment key={sec.id}>
                {NAV.find((g) => g.ids[0] === sec.id) && <div className="set-group">{NAV.find((g) => g.ids[0] === sec.id)!.title}</div>}
                <button type="button" tabIndex={-1} className={n === SECTION_OF[at] ? "on" : ""} title={sec.hint} onClick={() => setAt(FIRST_OF[n])}>
                  <b>{sec.title}</b>
                </button>
              </Fragment>
            ))}
          </nav>
          <div className="set-page">
            <div className="set-head">
              <b>{SECTIONS[SECTION_OF[at]].title}</b>
              <span>{SECTIONS[SECTION_OF[at]].hint}</span>
            </div>
            {/* 연결해야 쓰는 묶음인데 연결이 안 돼 있으면 먼저 알린다 */}
            {SECTIONS[SECTION_OF[at]].needs === "jira" && !config.jiraSite && (
              <button type="button" tabIndex={-1} className="set-needs" onClick={() => setAt(FIRST_OF[CONNECT])}>
                {tr("Jira가 연결돼 있지 않다. 연결 탭에서 먼저 연결한다 →")}
              </button>
            )}
            {SECTIONS[SECTION_OF[at]].needs === "argo" && argo && (!argo.installed || !argo.contexts.length) && (
              <button type="button" tabIndex={-1} className="set-needs" onClick={() => setAt(FIRST_OF[CONNECT])}>
                {tr("Argo CD에 로그인돼 있지 않다. 연결 탭에서 먼저 연결한다 →")}
              </button>
            )}
            <div className="set-card">
              {ROWS.map((row, i) =>
                SECTION_OF[i] !== SECTION_OF[at] || !shown(i) ? null : (
                <div key={`${row.label}-${i}`} className={"set-row" + (i === at ? " on" : "") + (row.kind === "keys" ? " keys" : "") + (row.kind === "theme" || row.kind === "bots" || row.kind === "crew" ? " stack" : "") + (row.under ? " child" : "")} onClick={() => setAt(i)}>
                  {row.kind === "keys" && <kbd className="set-kbd">{row.label}</kbd>}
                  <div className="set-label">
                    {row.kind !== "keys" && row.label}
                    <div className="set-note">{row.note}</div>
                    {row.kind === "toggle" && row.key === "remote" && config.remote && remoteUrl && (
                      <div className="set-remote">
                        {remoteUrl.startsWith("http") && <span className="set-qr" title={tr("폰 카메라로 찍는다")} dangerouslySetInnerHTML={{ __html: qrSvg(remoteUrl) }} />}
                        <div>
                          <button type="button" tabIndex={-1} className="set-url" title={tr("누르면 복사한다")} onClick={copyRemote}>
                            {remoteUrl}
                          </button>
                          {remoteUrl.startsWith("http") && (
                            <button type="button" tabIndex={-1} className="set-copy" onClick={copyRemote}>
                              {copied ? tr("복사했다") : tr("주소 복사")}
                            </button>
                          )}
                          {remoteUrl.startsWith("http") && <div className="set-note">{tr("폰 카메라로 QR을 찍어 연 뒤, 공유 단추에서 \"홈 화면에 추가\"를 누르면 다음부터는 아이콘으로 들어온다. 주소를 외울 일이 없다.")}</div>}
                        </div>
                      </div>
                    )}
                    {/* 폰 푸시: 명령을 손으로 적지 않고 단추 하나로 켠다. ntfy(공개 푸시 중계)에 남이 못 맞힐 주제를 하나 만들어 그리로 보낸다 */}
                    {row.kind === "text" && row.key === "notifyCommand" && (() => {
                      const topic = config.notifyCommand.match(/ntfy\.sh\/([A-Za-z0-9_-]{8,})/)?.[1];
                      if (!config.notifyCommand.trim())
                        return (
                          <div className="set-remote">
                            <div>
                              <button type="button" tabIndex={-1} className="set-copy" onClick={() => set("notifyCommand", `curl -s -H "Title: $JULGI_TITLE" -d "$JULGI_BODY" https://ntfy.sh/julgi-${crypto.randomUUID().replace(/-/g, "").slice(0, 20)} >/dev/null`)}>
                                {tr("폰 푸시 켜기 (ntfy)")}
                              </button>
                              <div className="set-note">{tr("ntfy.sh에 나만 아는 주제를 하나 만들어 알림을 보낸다. 세션 이름과 알림 한 줄이 그 서비스를 거친다. 내 서버가 있으면 주소를 고쳐 쓴다")}</div>
                            </div>
                          </div>
                        );
                      if (!topic) return null;
                      return (
                        <div className="set-remote">
                          <span className="set-qr" title={tr("폰 카메라로 찍는다")} dangerouslySetInnerHTML={{ __html: qrSvg(`https://ntfy.sh/${topic}`) }} />
                          <div className="set-note">{tr("폰에 ntfy 앱을 깔고 이 QR을 찍어 그 주제를 구독하면, 세션이 내 차례가 될 때 폰에 알림이 온다. 맥에서 Julgi 창을 안 보고 있을 때만 보낸다")}</div>
                        </div>
                      );
                    })()}
                  </div>
                  <div className="set-value">
                    {row.kind === "theme" &&
                      THEMES.map((t) => (
                        <button key={t.id} type="button" tabIndex={-1} className={"swatch" + (t.id === config.theme ? " picked" : "")} style={{ background: t.bg }} title={t.note} onClick={() => set("theme", t.id)}>
                          <i style={{ background: t.accent }} />
                          <i style={{ background: t.wait }} />
                          <span style={{ color: t.ink }}>{t.name}</span>
                        </button>
                      ))}
                    {row.kind === "number" && (
                      <span className="set-stepper">
                        <button type="button" tabIndex={-1} className="set-step" onClick={() => nudge(row, -1)}>
                          −
                        </button>
                        <span className="set-num">{row.show(config[row.key] as number)}</span>
                        <button type="button" tabIndex={-1} className="set-step" onClick={() => nudge(row, 1)}>
                          +
                        </button>
                      </span>
                    )}
                    {row.kind === "pick" && row.key === "lang" && resolveLang(config.lang) !== getLang() && (
                      // 언어는 켤 때 정해진다. 바꿨으면 그 자리에서 다시 켤 수 있게 한다. 단추의 글은 두 언어로 다 적는다: 방금 고른 언어를 못 읽을 수도 있다
                      <button type="button" tabIndex={-1} className="set-restart" onClick={() => void invoke("app_restart")}>
                        {"Restart to apply · 다시 켜서 적용" /* 두 언어로 다 보인다 i18n-ok */}
                      </button>
                    )}
                    {row.kind === "pick" && (
                      <span className="set-seg">
                        {row.options.map(([value, label]) => (
                          <button key={value} type="button" tabIndex={-1} className={config[row.key] === value ? "yes" : ""} onClick={() => set(row.key, value)}>
                            {label}
                          </button>
                        ))}
                      </span>
                    )}
                    {row.kind === "key" && (
                      <button type="button" tabIndex={-1} className={"set-toggle" + (taking && i === at ? " yes" : "")} onClick={() => (setAt(i), setTaking(true))}>
                        {taking && i === at ? tr("쓸 키를 누른다…") : showKey(String(config[row.key])) || tr("안 씀")}
                      </button>
                    )}
                    {row.kind === "toggle" && (
                      <button type="button" tabIndex={-1} role="switch" aria-checked={!!config[row.key]} className={"set-switch" + (config[row.key] ? " yes" : "")} onClick={() => nudge(row, 1)}>
                        <i />
                        <span>{config[row.key] ? tr("켜짐") : tr("꺼짐")}</span>
                      </button>
                    )}
                    {row.kind === "github" && (
                      <span className="set-gh">
                        {gh === undefined ? (
                          <span className="set-note">{tr("보는 중")}</span>
                        ) : !gh[0] ? (
                          <span className="set-note">{tr("gh가 없다 · 터미널에서 brew install gh")}</span>
                        ) : gh[1] ? (
                          <span className="set-on">{tr`● ${gh[1]}로 연결됨`}</span>
                        ) : (
                          <button type="button" tabIndex={-1} className="set-toggle" onClick={onConnect}>
                            {tr("연결하기")}
                          </button>
                        )}
                      </span>
                    )}
                    {row.kind === "account" && <span className="set-account">{accountLine(accounts[row.who]) || tr("로그인 안 됨")}</span>}
                    {row.kind === "share" && (
                      <span className="set-share" onClick={(e) => e.stopPropagation()}>
                        <button type="button" tabIndex={-1} className="set-toggle" onClick={() => void exportSetup()}>
                          {tr("내보내기")}
                        </button>
                        <label className="set-toggle">
                          {tr("가져오기")}
                          <input type="file" accept=".json,application/json" tabIndex={-1} hidden onChange={(e) => (e.target.files?.[0] && void e.target.files[0].text().then(readSetup), (e.target.value = ""))} />
                        </label>
                        {incoming && (
                          <span className="set-share-in">
                            <span>
                              {incoming.values.length || incoming.bots.length
                                ? tr`바뀌는 값 ${incoming.values.length}개${incoming.values.length ? ": " + incoming.values.slice(0, 8).map(([k]) => k).join(", ") + (incoming.values.length > 8 ? " …" : "") : ""} · 새 규칙 ${incoming.bots.length}개`
                                : tr("지금 설정과 다른 것이 없다")}
                            </span>
                            {(incoming.values.length > 0 || incoming.bots.length > 0) && (
                              <button type="button" tabIndex={-1} className="set-toggle yes" onClick={applySetup}>
                                {tr("적용")}
                              </button>
                            )}
                            <button type="button" tabIndex={-1} className="set-toggle" onClick={() => setIncoming(null)}>
                              {tr("취소")}
                            </button>
                          </span>
                        )}
                        {shareNote && <span className="set-note">{shareNote}</span>}
                      </span>
                    )}
                    {row.kind === "bg" && (
                      <span className="set-bg" onClick={(e) => e.stopPropagation()}>
                        {BACKDROPS.map((b) => (
                          <button key={b.id} type="button" tabIndex={-1} className={"set-bg-pick" + (bg === presetOf(b.id) ? " on" : "")} title={tr("들어 있는 그림")} onClick={() => onBg(presetOf(b.id))}>
                            <img src={b.url} alt="" />
                          </button>
                        ))}
                        {bg && !bg.startsWith("preset:") && (
                          <span className="set-bg-pick on">
                            <img src={bg} alt="" />
                          </span>
                        )}
                        <label className="set-toggle">
                          {tr("내 사진…")}
                          <input type="file" accept="image/*" tabIndex={-1} hidden onChange={(e) => e.target.files?.[0] && void shrinkPhoto(e.target.files[0]).then(onBg).catch(() => {})} />
                        </label>
                        {bg && (
                          <button type="button" tabIndex={-1} className="set-toggle" onClick={() => onBg(null)}>
                            {tr("빼기")}
                          </button>
                        )}
                      </span>
                    )}
                    {row.kind === "crew" && (
                      <div className="set-bots" onClick={(e) => e.stopPropagation()}>
                        {crew.map((b) => {
                          const put = (patch: Partial<Bot>) => onCrew(crew.map((x) => (x.id === b.id ? { ...x, ...patch } : x)));
                          const wake = (i: number, patch: Partial<Bot["wakes"][number]>) => put({ wakes: b.wakes.map((w, at) => (at === i ? { ...w, ...patch } : w)) });
                          return (
                            <div key={b.id} className={"set-bot" + (b.on ? " on" : "")}>
                              <div className="set-bot-head">
                                <button type="button" tabIndex={-1} className="set-bot-face tile" style={{ "--tint": tintOf(b) } as React.CSSProperties} title={tr("얼굴 고르기")} onClick={() => setFaceOf(facing === "crew:" + b.id ? "" : "crew:" + b.id)}>
                                  <BotFace image={faceOf(b)} size={40} />
                                </button>
                                <input tabIndex={-1} className="set-bot-name" value={b.name} placeholder={tr("이름")} spellCheck={false} onChange={(e) => put({ name: e.target.value })} />
                                <span className="set-note set-bot-job">{tr`오늘 ${runsToday(b)}번 깸 · 하루 ${b.cap}번까지`}</span>
                                <button type="button" tabIndex={-1} className="set-toggle" disabled={!b.role.trim()} title={tr("조건을 기다리지 않고 지금 한 번 깨운다")} onClick={() => onWakeBot(b)}>
                                  {tr("지금 깨우기")}
                                </button>
                                <button type="button" tabIndex={-1} className={"set-toggle" + (b.on ? " on" : "")} onClick={() => put({ on: !b.on })}>
                                  {b.on ? tr("켬") : tr("끔")}
                                </button>
                                <button type="button" tabIndex={-1} className="set-toggle" title={tr("이 봇을 지운다. 기억 파일은 남는다")} onClick={() => onCrew(crew.filter((x) => x.id !== b.id))}>
                                  ×
                                </button>
                              </div>
                              {facing === "crew:" + b.id && (
                                <div className="set-bot-faces">
                                  {Object.entries(ARTS).map(([name, url]) => (
                                    <button key={name} type="button" tabIndex={-1} className={!b.image && faceOf(b) === url ? "on" : ""} onClick={() => (put({ art: name, image: undefined }), setFaceOf(""))}>
                                      <BotFace image={url} size={40} />
                                    </button>
                                  ))}
                                  <label className="set-bot-up" title={tr("내 그림을 얼굴로 쓴다")}>
                                    {tr("내 그림…")}
                                    <input type="file" accept="image/*" tabIndex={-1} hidden onChange={(e) => e.target.files?.[0] && void shrinkImage(e.target.files[0]).then((image) => (put({ image }), setFaceOf(""))).catch(() => {})} />
                                  </label>
                                </div>
                              )}
                              <label>
                                <span>{tr("역할")}</span>
                                <textarea tabIndex={-1} rows={4} value={b.role} placeholder={tr("예: 새로 배정된 티켓을 읽고, 관련 코드를 찾아 원인과 고칠 방법을 정리한다. 코드는 고치지 않는다")} spellCheck={false} onChange={(e) => put({ role: e.target.value })} />
                              </label>
                              <label>
                                <span>{tr("일하는 폴더")}</span>
                                <input tabIndex={-1} value={b.cwd} placeholder={tr("비우면 기본 폴더")} spellCheck={false} onChange={(e) => put({ cwd: e.target.value })} />
                              </label>
                              <div className="set-bot-wakes">
                                <span>{tr("깨우는 일")}</span>
                                <div>
                                  {b.wakes.map((w, i) => (
                                    <div key={i} className="set-bot-wake">
                                      <select tabIndex={-1} value={w.source} onChange={(e) => wake(i, { source: e.target.value, when: "" })}>
                                        {SOURCES.map((src) => (
                                          <option key={src.id} value={src.id}>
                                            {SOURCE_NAMES[src.id] ?? src.id}
                                          </option>
                                        ))}
                                      </select>
                                      <input tabIndex={-1} value={w.when} placeholder={SOURCES.find((src) => src.id === w.source)?.hint || tr("비우면 전부")} spellCheck={false} onChange={(e) => wake(i, { when: e.target.value })} />
                                      <button type="button" tabIndex={-1} className="set-toggle" onClick={() => put({ wakes: b.wakes.filter((_, at) => at !== i) })}>
                                        ×
                                      </button>
                                    </div>
                                  ))}
                                  <button type="button" tabIndex={-1} className="set-toggle" onClick={() => put({ wakes: [...b.wakes, { source: "time", when: "" }] })}>
                                    {tr("+ 깨우는 일 더하기")}
                                  </button>
                                </div>
                              </div>
                              <label>
                                <span>{tr("하루 상한")}</span>
                                <input tabIndex={-1} type="number" min={1} max={50} value={b.cap} onChange={(e) => put({ cap: Math.min(50, Math.max(1, Number(e.target.value) || 1)) })} />
                              </label>
                              {b.runs.length > 0 && (
                                <div className="set-bot-wakes">
                                  <span>{tr("최근에 한 일")}</span>
                                  <div>
                                    {b.runs.slice(-5).reverse().map((r) => (
                                      <button key={r.at} type="button" tabIndex={-1} className="set-bot-run" disabled={!r.session} onClick={() => onOpenRun(r.session)}>
                                        <small>{new Date(r.at).toLocaleString(undefined, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</small>
                                        <span>{r.why}</span>
                                        <b>{r.session ? runLabel(r.session) : ""}</b>
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                        <button type="button" tabIndex={-1} className="set-toggle" onClick={() => onCrew([...crew, newBot(crypto.randomUUID().slice(0, 8), freeFace(crew))])}>
                          {tr("+ 봇 더하기")}
                        </button>
                      </div>
                    )}
                    {row.kind === "bots" && (
                      <div className="set-bots" onClick={(e) => e.stopPropagation()}>
                        {rules.map((b) => {
                          const put = (patch: Partial<Rule>) => onRules(rules.map((x) => (x.id === b.id ? { ...x, ...patch } : x)));
                          return (
                            <div key={b.id} className={"set-bot" + (b.on ? " on" : "")}>
                              <div className="set-bot-head">
                                <input tabIndex={-1} className="set-bot-name" value={b.name} placeholder={tr("이름")} spellCheck={false} onChange={(e) => put({ name: e.target.value })} />
                                <input tabIndex={-1} className="set-bot-job" value={b.job} placeholder={tr("하는 일 한 줄")} spellCheck={false} onChange={(e) => put({ job: e.target.value })} />
                                <select tabIndex={-1} className="set-bot-model" value={b.model ?? ""} title={tr("이 규칙의 상황을 가릴 모델")} onChange={(e) => put({ model: e.target.value || undefined })}>
                                  <option value="">{tr("판단 모델 따름")}</option>
                                  <optgroup label={tr("늘 최신")}>
                                    <option value="haiku">Haiku</option>
                                    <option value="sonnet">Sonnet</option>
                                    <option value="opus">Opus</option>
                                  </optgroup>
                                  <optgroup label={tr("버전을 정해서")}>
                                    {models.map(([id, name]) => (
                                      <option key={id} value={id}>
                                        {name || id}
                                      </option>
                                    ))}
                                    {b.model && !["haiku", "sonnet", "opus"].includes(b.model) && !models.some(([id]) => id === b.model) && <option value={b.model}>{b.model}</option>}
                                  </optgroup>
                                </select>
                                <span className="set-note">{tr`${b.runs}번 답함`}</span>
                                <button type="button" tabIndex={-1} className={"set-toggle" + (b.on ? " on" : "")} onClick={() => put({ on: !b.on })}>
                                  {b.on ? tr("켬") : tr("끔")}
                                </button>
                                <button type="button" tabIndex={-1} className="set-toggle" title={tr("이 규칙을 지운다")} onClick={() => onRules(rules.filter((x) => x.id !== b.id))}>
                                  ×
                                </button>
                              </div>
                              <label>
                                <span>{tr("이런 상황이면")}</span>
                                <textarea tabIndex={-1} rows={3} value={b.when} placeholder={tr("예: 끝냈다고 보고했는데 커밋하지 않았다")} spellCheck={false} onChange={(e) => put({ when: e.target.value })} />
                              </label>
                              <label>
                                <span>{tr("이 말을 보낸다")}</span>
                                <textarea tabIndex={-1} rows={3} value={b.say} placeholder={tr("예: 커밋해 줘")} spellCheck={false} onChange={(e) => put({ say: e.target.value })} />
                              </label>
                            </div>
                          );
                        })}
                        <button type="button" tabIndex={-1} className="set-toggle" onClick={() => onRules([...rules, { id: crypto.randomUUID().slice(0, 8), name: "", job: "", when: "", say: "", on: false, runs: 0 }])}>
                          {tr("+ 규칙 더하기")}
                        </button>
                      </div>
                    )}
                    {row.kind === "argo" && (
                      <span className="set-argo" onClick={(e) => e.stopPropagation()}>
                        {argo === undefined ? (
                          <span className="set-note">{tr("보는 중")}</span>
                        ) : !argo.installed ? (
                          <span className="set-gh">
                            <span className="set-note">{tr("argocd가 없다")}</span>
                            <button type="button" tabIndex={-1} className="set-toggle" onClick={() => onRun("brew install argocd", tr("argocd 설치"))}>
                              {tr("설치하기 (brew install argocd)")}
                            </button>
                          </span>
                        ) : (
                          <>
                            {argo.contexts.map((c) => {
                              const lost = argoLogin.includes(c.name);
                              return (
                                <span key={c.name} className="set-gh">
                                  <span className={lost ? "set-note" : "set-on"}>{lost ? tr`${c.name} · 다시 로그인 필요` : `● ${c.name}`}</span>
                                  <button type="button" tabIndex={-1} className="set-toggle" disabled={!argoHost(c.server || c.name)} onClick={() => onRun(argoLoginCommand(c.server || c.name, argoSso, c.name), tr("Argo CD 로그인"))}>
                                    {tr("다시 로그인")}
                                  </button>
                                  <button
                                    type="button"
                                    tabIndex={-1}
                                    className="set-toggle danger"
                                    onClick={() => void invoke("argo_logout", { context: c.name }).finally(() => void invoke<NonNullable<typeof argo>>("argo_status").then(setArgo, () => {}))}
                                  >
                                    {tr("끊기")}
                                  </button>
                                </span>
                              );
                            })}
                            {argo.contexts.length > 0 && !argoAdd ? (
                              <button type="button" tabIndex={-1} className="set-link" onClick={() => setArgoAdd(true)}>
                                {tr("+ 다른 서버 추가")}
                              </button>
                            ) : (
                            <span className="set-jira form">
                              <input tabIndex={-1} value={argoServer} placeholder={tr("서버 주소 (argocd.example.com)")} spellCheck={false} onChange={(e) => setArgoServer(e.target.value)} />
                              <span className="set-seg">
                                {[[true, "SSO"], [false, tr("아이디·비밀번호")]].map(([v, l]) => (
                                  <button key={String(v)} type="button" tabIndex={-1} className={argoSso === v ? "yes" : ""} onClick={() => setArgoSso(v as boolean)}>
                                    {l}
                                  </button>
                                ))}
                              </span>
                              <span className="set-form-foot">
                                <button type="button" tabIndex={-1} className="set-toggle primary" disabled={!argoHost(argoServer)} onClick={() => onRun(argoLoginCommand(argoServer, argoSso), tr("Argo CD 로그인"))}>
                                  {tr("로그인")}
                                </button>
                              </span>
                            </span>
                            )}
                          </>
                        )}
                      </span>
                    )}
                    {row.kind === "jira" &&
                      (config.jiraSite && jira.name ? (
                        <span className="set-gh">
                          <span className="set-on">● {jira.name} · {config.jiraSite.replace(/^https:\/\//, "")}</span>
                          <button type="button" tabIndex={-1} className="set-toggle danger" onClick={disconnectJira}>
                            {tr("끊기")}
                          </button>
                        </span>
                      ) : (
                        <span className="set-jira form" onClick={(e) => e.stopPropagation()}>
                          <input tabIndex={-1} value={jiraForm.site} placeholder={tr("https://회사.atlassian.net")} spellCheck={false} onChange={(e) => setJiraForm({ ...jiraForm, site: e.target.value })} />
                          {jiraForm.kind === "cloud" && <input tabIndex={-1} value={jiraForm.email} placeholder={tr("이메일")} spellCheck={false} onChange={(e) => setJiraForm({ ...jiraForm, email: e.target.value })} />}
                          <input tabIndex={-1} type="password" value={jiraForm.token} placeholder={jiraForm.kind === "cloud" ? tr("API 토큰") : tr("개인 액세스 토큰")} onChange={(e) => setJiraForm({ ...jiraForm, token: e.target.value })} />
                          <span className="set-seg">
                            {[["cloud", "Cloud"], ["server", "Server/DC"]].map(([v, l]) => (
                              <button key={v} type="button" tabIndex={-1} className={jiraForm.kind === v ? "yes" : ""} onClick={() => setJiraForm({ ...jiraForm, kind: v })}>
                                {l}
                              </button>
                            ))}
                          </span>
                          {jira.error && <span className="set-err">{jira.error}</span>}
                          <span className="set-form-foot">
                            {jiraForm.kind === "cloud" && (
                              <button type="button" tabIndex={-1} className="set-link" onClick={() => void openUrl("https://id.atlassian.com/manage-profile/security/api-tokens")}>
                                {tr("토큰 만들기 ↗")}
                              </button>
                            )}
                            <button type="button" tabIndex={-1} className="set-toggle primary" disabled={jira.busy || !jiraForm.token || jiraForm.site.length < 10} onClick={connectJira}>
                              {jira.busy ? tr("확인 중") : tr("연결하기")}
                            </button>
                          </span>
                        </span>
                      ))}
                    {row.kind === "datadog" &&
                      (config.datadogSite ? (
                        <span className="set-gh">
                          <span className="set-on">● {config.datadogSite}</span>
                          <button type="button" tabIndex={-1} className="set-toggle danger" onClick={disconnectDd}>
                            {tr("끊기")}
                          </button>
                        </span>
                      ) : (
                        <span className="set-jira form" onClick={(e) => e.stopPropagation()}>
                          <span className="set-seg">
                            {[["datadoghq.com", "US1"], ["us3.datadoghq.com", "US3"], ["us5.datadoghq.com", "US5"], ["datadoghq.eu", "EU"], ["ap1.datadoghq.com", "AP1"]].map(([v, l]) => (
                              <button key={v} type="button" tabIndex={-1} className={ddForm.site === v ? "yes" : ""} onClick={() => setDdForm({ ...ddForm, site: v })}>
                                {l}
                              </button>
                            ))}
                          </span>
                          <input tabIndex={-1} type="password" value={ddForm.api} placeholder={tr("API 키")} onChange={(e) => setDdForm({ ...ddForm, api: e.target.value })} />
                          <input tabIndex={-1} type="password" value={ddForm.app} placeholder={tr("Application 키")} onChange={(e) => setDdForm({ ...ddForm, app: e.target.value })} />
                          {dd.error && <span className="set-err">{dd.error}</span>}
                          <span className="set-form-foot">
                            <button type="button" tabIndex={-1} className="set-link" onClick={() => void openUrl(`${ddForm.site === "datadoghq.com" || ddForm.site === "datadoghq.eu" ? "https://app." : "https://"}${ddForm.site}/organization-settings/application-keys`)}>
                              {tr("키 만들기 ↗")}
                            </button>
                            <button type="button" tabIndex={-1} className="set-toggle primary" disabled={dd.busy || !ddForm.api || !ddForm.app} onClick={connectDd}>
                              {dd.busy ? tr("확인 중") : tr("연결하기")}
                            </button>
                          </span>
                        </span>
                      ))}
                    {row.kind === "gitlab" && (
                      <span className="set-gh">
                        {lab === undefined ? (
                          <span className="set-note">{tr("보는 중")}</span>
                        ) : !lab?.[0] ? (
                          <span className="set-note">{tr("glab이 없다 · 터미널에서 brew install glab")}</span>
                        ) : lab[1] ? (
                          <span className="set-on">{tr`● ${lab[1]}로 연결됨`}</span>
                        ) : (
                          <button type="button" tabIndex={-1} className="set-toggle" onClick={onConnectLab}>
                            {tr("연결하기")}
                          </button>
                        )}
                      </span>
                    )}
                    {row.kind === "text" && <input tabIndex={-1} list={row.statuses && statuses.length ? "jira-statuses" : undefined} value={config[row.key] as string} placeholder={row.hint} spellCheck={false} onFocus={() => setAt(i)} onChange={(e) => set(row.key, e.target.value)} />}
                    {row.kind === "text" &&
                      row.statuses &&
                      statuses.length > 0 &&
                      !statuses.some(({ name }) => name.toLowerCase() === (config[row.key] as string).trim().toLowerCase()) && (
                        // 적힌 이름이 이 Jira에 없거나 비어 있다. 같은 범주의 상태를 후보로 내서 고르게 한다. 안 고르면 비운 채로 두고 묻지 않는다
                        <div className="set-cands" onClick={(e) => e.stopPropagation()}>
                          <span>{(config[row.key] as string).trim() ? tr("이 Jira에 없는 상태 이름이다. 고른다:") : tr("비어 있어 묻지 않는다. 고르려면:")}</span>
                          {statuses
                            .filter((st) => !row.category || st.category === row.category)
                            .slice(0, 8)
                            .map((st) => (
                              <button key={st.name} type="button" tabIndex={-1} onClick={() => set(row.key, st.name)}>
                                {st.name}
                              </button>
                            ))}
                          {!!(config[row.key] as string).trim() && (
                            <button type="button" tabIndex={-1} className="clear" onClick={() => set(row.key, "")}>
                              {tr("비우기")}
                            </button>
                          )}
                        </div>
                      )}
                  </div>
                </div>
                ),
              )}
            </div>
          </div>
        </div>
        <datalist id="jira-statuses">
          {statuses.map(({ name }) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <Hint text={tr("Tab 묶음 넘기기 · ↑↓ 고르기 · ←→ 바꾸기 · Enter 켜고 끄기, 글 고치기 · 바로 적용된다 · Esc · 나머지 값은 ~/.julgi/config.json")} />
      </div>
    </div>
  );
}
