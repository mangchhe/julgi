# Julgi 참고 문서

[README](readme/README.ko.md)에 다 싣기에는 긴 것들이다: 세션에 주는 권한, 붙여 쓰는 자리, 설정, 파일, 아직 안 된 것.

[English](reference.md) · 한국어

## Julgi가 세션에 주는 권한

오픈소스로 쓰기 전에 알아 둘 것들이다. 전부 설정으로 끄거나 좁힐 수 있다.

- **규칙의 모델 목록도 Claude Code의 로그인 토큰을 읽는다.** 대신 답하기 탭을 열면 같은 토큰으로 `api.anthropic.com/v1/models`에 이 로그인으로 쓸 수 있는 모델을 묻는다. 다른 곳에는 보내지 않는다.
- **간단한 허락은 대신 답하게 할 수 있다**(`autoAllow`, 기본은 꺼짐). `look`은 아무것도 바꾸지 않는 명령(git status/diff/log, ls, gh와 glab의 보기)을, `check`는 거기에 시험과 빌드를 더한다. 시험과 빌드는 프로젝트의 스크립트를 돌린다. 세션을 띄울 때 Claude Code의 허락 규칙으로 넘긴다. 파일 내용을 읽는 명령(cat, grep)은 들어 있지 않다. 원하면 `allowRules`에 적는다.
- **`julgi` 명령은 묻지 않고 실행된다.** Julgi의 스킬이 전부 이 명령 하나를 부르기 때문이다.
- **세션이 자기 티켓을 옮길 수 있다.** `julgi ticket move "<상태>"`는 그 세션에 이어진 Jira 티켓을 옮겨 달라고 Julgi에게 부탁한다. 호출은 Julgi가 하고, 세션은 토큰을 보지 못한다. 그 세션에 이어진 티켓에만 된다.
- **`~/.julgi/grown`에 쓰는 것과 대화 기록(`~/.claude/projects`)·스킬 폴더를 읽는 것도 묻지 않는다.** 스킬을 만들고 다듬는 세션이 쓴다.
- **선호 노트가 세션의 시스템 프롬프트에 붙는다**(`--append-system-prompt-file`). `brain`을 끄면 붙지 않는다.
- **사용량 보기를 켜면 Claude Code의 로그인 토큰을 읽는다.** 키체인(맥 밖에서는 `~/.claude/.credentials.json`)에서 읽어 `api.anthropic.com/api/oauth/usage`에만 보내고, 어디에도 적지 않는다. 문서에 없는 주소라 어느 날 안 나올 수 있다. 기본은 꺼짐이다.
- **폰에서 보기를 켜면 포트 하나가 열린다**(기본 4747). Tailscale 망(100.64.0.0/10)과 이 맥에서 온 것만 받고, 같은 Tailscale 계정의 기기(`tailscale whois`로 확인, 태그를 단 기기는 빼고)이거나 주소에 든 토큰(`~/.julgi/remote-token`)이 맞아야 한다. 기본은 꺼짐이다.
- **지도에 든 레포는 세션이 묻지 않고 읽을 수 있다**(`--settings`의 `Read` 허락). 고치려면 평소처럼 허락을 묻는다.
- **"이 폴더를 믿느냐"는 물음을 대신 넘기는 폴더가 있다.** 기본 폴더, `autoTrust`에 적은 폴더, 그리고 `mapRoot`나 `repos`로 직접 정해 둔 레포들.
- **"Resume this conversation?"에는 이어 간다고 대신 답한다**(`autoResume`). Julgi가 세션을 다시 띄울 때 나오는 물음이다. 세션을 다시 연 것은 이어 가겠다는 뜻이고, 이게 없으면 재웠다 깨울 때마다 그 물음에서 멈춰 선다.
- **지도를 그릴 때 레포를 원격에서 받아 온다.** 고친 파일이 없고 기본 브랜치에 있는 레포만 앞으로 당긴다(`mapFetch`).
- **판단에 쓰는 모델 호출**은 `claude -p`로 나간다. 도구 없이 글만 주고받고 대화 기록을 남기지 않는다. 브리핑과 걸러 읽기에는 변경 내용(diff)이, 선호를 뽑을 때는 내가 한 말이 들어간다.

## 붙여 쓰는 자리

본체는 Claude Code와 git만 안다. 회사나 개인의 것은 설정으로 붙인다.

- `pluginDirs`: 팀이나 개인의 스킬 폴더를 세션에 같이 얹는다.
- `saveCommand`: `⌘S`로 지금 세션에 보낼 말.
- `worksCommand`: 세션을 "작업"으로 묶을 때 쓸 작업 목록을 JSON으로 내놓는 명령.
- `repoPatterns`: 폴더가 지워져 git으로 레포를 알 수 없을 때 경로에서 레포 이름을 뽑는 정규식.
- `scriptShow`, `scriptEntry`: 스크립트나 SDK가 돌린 세션(`claude -p` 같은 것)을 목록에 어떻게 둘지 정한다. `scriptShow`는 `group`(기본, 맨 아래 한 묶음으로 접음), `hide`(빼고 `⌘K`로만 찾음), `mix`(섞음). 대화 기록의 `entrypoint`가 `scriptEntry`(기본 `sdk`, 쉼표로 여럿)로 시작하면 스크립트가 돌린 세션으로 본다.
- `rules.json`: 대신 답하기 규칙. 규칙 하나는 "이런 상황이면(`when`) 이 말을 보낸다(`say`)"이다. 세션이 답을 끝냈을 때 그 답이 켜 둔 규칙의 상황에 들어맞으면 Julgi가 그 말을 대신 보낸다. 고르라는 물음, 정보를 기다리는 물음, 되돌리기 어려운 일(푸시, 머지, 배포, 삭제)을 묻는 물음에는 답하지 않고, 한 세션에 연달아 세 번까지만 보낸다. 설정의 "규칙"에서 더하고 고친다. `triage`가 켜져 있어야 한다.
- `stripEnv`: Julgi가 띄우는 셸에 넘기지 않을 환경 변수 앞머리.
- `models`: 판단마다 쓸 모델을 직접 정한다.

## 설정

`⌘,`에서 바꾸면 바로 적용되고 `~/.julgi/config.json`에 남는다. 화면에 없는 값은 파일을 직접 고친다.

| 값 | 기본 | 뜻 |
|---|---|---|
| `lang` | `auto` | 화면 글의 언어. `auto`는 시스템이 한국어면 한국어, 아니면 영어. `en`, `ko`. 다시 켜야 적용된다 |
| `theme` | `ink` | 화면 색. `navy`, `graphite`, `forest`, `plum`, `sand`, `tokyo-night`, `catppuccin`, `dracula`, `nord`, `paper` |
| `thinking` | `balanced` | 판단 모델의 수준. `light`(전부 Haiku), `balanced`, `deep` |
| `termPad`, `termLine`, `cursorStyle`, `cursorBlink` | 8, 115, `block`, 켬 | 터미널의 안쪽 여백(px), 줄 간격(%), 커서 모양(`block`, `bar`, `underline`)과 깜빡임 |
| `dimOthers` | 0 | 지금 치고 있지 않은 칸을 어둡게 하는 정도(%) |
| `winOpacity`, `winBlur` | 100, 켬 | 창의 불투명도(%)와 비치는 뒤쪽 흐림. 100에서 처음 낮출 때는 다시 켜야 터미널 바탕까지 비친다 |
| `bgShow`, `bgBlur` | 25, 0 | 배경 사진(`background.txt`)이 비치는 정도(%)와 흐림(px) |
| `hotTokens` | 150000 | 이보다 큰 세션에 보낼 때는 갈아탄 뒤 보낸다 |
| `sleepHours` | 3 | 이 시간 넘게 쉰 세션을 재운다. 0이면 안 재운다 |
| `splitPx` | 520 | 목록에서 세션을 열 때 칸 하나가 이만큼(px) 넓게 나오면 옆에 새 칸을 낸다. 모자라면 지금 칸의 세션을 바꾼다 |
| `autoFill` | 켜짐 | 내 차례인 세션을 빈 칸에 올리고 오래 빈 칸은 없앤다. 보고 있는 칸은 바꾸지 않는다 |
| `summarize` | 켜짐 | 세션을 요약하고 이름을 붙인다. 이름은 한 번만 짓고, 일이 넘어가면 지금 하는 일을 ⌘I 정보에 따로 적는다 |
| `judgeMerges` | 켜짐 | 같은 일이면 묻지 않고 줄기로 묶는다 |
| `brain` | 켜짐 | 브레인에 담고 꺼낸다 |
| `autoLead` | 켜짐 | 여러 레포에 걸친 큰 일은 조율자로 세운다 |
| `taskWorktree` | 켜짐 | 일감은 따로 딴 워크트리에서 한다 |
| `growSkills` | 켜짐 | 되풀이한 일을 스킬로 만들고, 자주 쓰는 스킬을 다듬는다. 각각 한 주에 하나까지 |
| `brief` | 켜짐 | 세션이 코드를 고치면 무엇을 왜 바꿨는지 요약한다 |
| `check` | 켜짐 | 브리핑 뒤에 더 큰 모델이 변경을 다시 읽고 틀린 곳을 짚는다 |
| `reviewHour`, `reviewDay` | 12, 1 | 점검을 도는 시각(0–23)과 매주 점검 요일(0이 일요일). 놓쳤으면 다음에 켰을 때 돈다 |
| `remote`, `remotePort` | 꺼짐, 4747 | 폰에서 보기 |
| `usage` | 꺼짐 | 아래 상태 줄에 Claude 구독 사용량(5시간 창, 주간)을 보여 준다 |
| `codexUsage` | 켬 | 그 옆에 Codex 한도를 보여 준다. Codex CLI가 대화 기록에 적어 둔 마지막 값을 읽는다(네트워크 안 씀) |
| `memoryLimitGb` | 5 | 세션들의 메모리 합계가 이만큼을 넘으면 쉬는 세션부터 재운다. 0이면 안 한다 |
| `skipPermissions` | `off` | 허락을 묻지 않고 띄운다. `mine`(내가 연 세션만), `all` |
| `triage` | 켜짐 | 끝난 답을 읽고, 내가 정하거나 답할 것이 있을 때만 내 차례로 올린다 |
| `restartResume` | 켜짐 | 세션이 일하는 중에 Julgi를 껐거나 컴퓨터가 꺼졌다가 30분 안에 다시 켜면, 그 세션들에게 이어서 하라고 보낸다 |
| `limitResume` | 켜짐 | 사용 한도에 걸려 멈춘 세션은 답에 적힌 풀리는 시각을 기억했다가, 그때까지 아무도 말하지 않았으면 "멈춘 곳부터 이어서 해 줘"를 보낸다 |
| `longRunMin` | 30 | 한 번 시킨 일이 이만큼(분) 넘게 돌면 한 번 알린다. 0이면 끈다 |
| `voiceEnterWords`, `voiceEnterMs` | 1, 1500 | Claude Code 받아쓰기(Space 꾹)를 떼고도 안 보냈으면, 이만큼 기다린 뒤 입력 칸 글이 이 단어 수 이상일 때 Enter를 누른다. 0이면 끔 |
| `autoResume` | 켬 | 오래 쉰 큰 세션을 다시 띄울 때 Claude Code가 묻는 "Resume this conversation?"에 이어 간다고 대신 답한다 |
| `morning`, `morningHours` | 켜짐, 6 | 이 시간 넘게 비웠다 돌아오면 브리핑을 띄운다 |
| `autoAllow`, `allowRules` | `off`, 없음 | 묻지 않고 넘길 명령: `look`(살펴보기), `check`(시험과 빌드까지), 그리고 직접 적은 앞머리나 규칙 |
| `notify` | 켜짐 | 창을 안 보고 있을 때 내 차례가 오면 알린다 |
| `notifySound`, `notifySoundName` | 켜짐, `Glass` | 그 알림에 소리를 낸다. 어느 macOS 알림음인지 |
| `sessionWorktree` | 꺼짐 | `⌘N`이나 `⌘K`로 여는 세션을 제 워크트리(브랜치 `julgi/<번호>`)에서 연다 |
| `notifyCommand` | 없음 | 그 알림과 함께 돌릴 셸 명령. 제목은 `$JULGI_TITLE`, 내용은 `$JULGI_BODY`. 폰으로 알림을 보내는 도구를 잇는다 |
| `mapRoot` | 없음 | 레포가 모여 있는 폴더. 그 아래의 git 레포가 지도에 들어간다 |
| `mapFetch` | 켜짐 | 지도를 그리기 전에 원격에서 받아 온다 |
| `defaultDir` | `~/julgi` | 레포가 드러나지 않는 일을 여는 폴더 |
| `editor` | (비어 있음) | 파일 보기 창의 "밖에서 열기"와 글이 아닌 파일을 여는 앱. 응용 프로그램 폴더에 보이는 이름으로 적는다(예: `Visual Studio Code`). 비우면 macOS가 그 확장자에 정한 앱 |
| `hotkey` | `ctrl+super+KeyJ` | 어느 앱에서든 창을 꺼내고 넣는 키 |

## 연결 설정 (GitHub · GitLab · Jira)

`⌘,`의 "연결" 묶음에 있다.

| 값 | 기본 | 뜻 |
|---|---|---|
| `prWatch` | `mine` | 챙길 PR. `mine`(내가 연 PR 전부), `session`(세션이 올린 PR만), `off` |
| `ciWatch` | 켬 | 열려 있거나 최근에 쓴 세션의 레포에서 내가 돌린 CI(GitHub Actions, GitLab 파이프라인)를 읽는다. 끝나면 알리고 깨진 것은 `⌘J`에 올린다 |
| `argoWatch`, `argoLagMin` | 켬, 15 | `argocd` CLI로 Argo CD 배포 상태를 본다(읽기만). `argoLagMin`: OutOfSync가 이만큼(분) 이어지면 알린다. 0이면 끔 |
| `argoApps` | 없음 | 덮어쓰기: 앱을 레포에 직접 잇는다(`레포=앱 이름 패턴`, `*`나 `/정규식/`, 쉼표로 여럿). 기본 판정보다 먼저다. 기본: 앱의 소스 레포가 레포의 원격과 같음, 다음으로 배포된 이미지의 경로 조각이 레포 이름과 같음 |
| `argoEnvLabel` | 없음 | 덮어쓰기: 환경 이름을 읽을 라벨 키. 기본: `env`, `environment`, 다음으로 네임스페이스, 클러스터 이름 |
| `argoTagCommit` | 없음 | 덮어쓰기: 이미지 태그에서 커밋을 꺼낼 정규식(캡처 그룹 1). 기본: 태그 안의 7~40자리 16진수 조각을 모두 git에 물어 커밋인 것을 찾고, 안 되면 태그 그대로를 git 태그로 본다 |
| `argoTagParam` | 없음 | 덮어쓰기: 배포 이력에서 그 배포의 이미지를 찾을 때, 태그를 담은 Helm 파라미터나 values 키의 이름을 가리는 정규식. 기본: `image.tag`처럼 마지막 마디가 `tag`인 이름. Kustomize의 `images`는 늘 읽는다 |
| `prEveryMin`, `askEveryMin` | 2, 5 | PR과 리뷰 요청을 보는 주기(분) |
| `refreshOnFocus` | 켜짐 | Julgi 창으로 돌아오면 바로 다시 본다 |
| `prViewRefreshSec` | 30 | PR 화면을 열어 둔 동안 새로 읽는 주기(초). 0이면 끈다 |
| `wakeOnPr` | 꺼짐 | 잠든 세션의 PR에 일이 생기면 그 세션을 바로 깨운다 |
| `reviewAsks` | 켜짐 | 나한테 온 리뷰 요청을 `⌘J`에 넣고 알린다 |
| `datadogSite` | 없음 | Datadog 사이트(`datadoghq.com`, `us5.datadoghq.com`, `datadoghq.eu` …). API 키와 Application 키는 macOS 키체인에만 있다 |
| `jiraSite`, `jiraEmail`, `jiraKind` | 없음 | Jira 사이트 주소, 이메일, `cloud`/`server`. 토큰은 여기 없고 macOS 키체인에만 있다 |
| `jiraWatch`, `jiraEveryMin` | `mine`, 5 | 내게 배정된 티켓을 보는지와 주기(분) |
| `jiraStartTransition`, `jiraPrTransition`, `jiraMergeTransition` | `In Progress`, `In Review`, `Done` | 시작할 때, PR을 올리면, 머지되면 제안할 상태. 비우면 묻지 않는다 |
| `jiraRepos` | 없음 | 프로젝트 키 → 레포 (`ABC=acme-api, OPS=acme-infra`). 티켓으로 시작할 때 저절로 채운다 |
| `jiraQuiet` | 없음 | 조용히 받을 댓글 작성자(표시 이름이나 계정 ID, 쉼표로 구분). 알리지 않고 `⌘J`에도 안 올린다. 봇 계정은 늘 조용히 받는다 |
| `bugParallel` | 3 | 작업 페이지에서 버그를 한꺼번에 맡길 때 동시에 진단할 수 |

연결이 쓰는 것:

- **GitHub**: `gh`(GitHub CLI). 로그인과 토큰은 `gh`가 갖고 있다.
- **GitLab**: `glab`(GitLab CLI)의 `glab api`. 로그인과 토큰은 `glab`이 갖고 있다.
- **Argo CD**: `argocd` CLI, 읽기만(`context`, `app list`, `app get`). 로그인과 토큰은 `argocd`가 갖고 있다(`argocd login <서버>`). 로그인해 둔 서버(context)를 모두 읽는다. sync, rollback, 삭제는 하지 않는다.
- **Jira**: REST API를 직접 부른다. API 토큰은 macOS 키체인(`julgi-jira`)에만 두고, 명령줄 인자에 실리지 않게 넘긴다.
- 셋 다 웹훅이 아니라 주기 조회다. Julgi는 받을 서버가 없다.

## 설정을 나누기

설정은 전부 `~/.julgi` 아래의 글 파일이라, 그 폴더를 옮기거나 dotfiles로 관리하면 된다. 남과 나눌 때는 `⌘,` → 설정 파일에서 내보낸다.

- **내보내기**는 `~/.julgi/share/julgi-setup.json` 한 파일을 쓰고 클립보드에도 복사한다. 생김새, 일하는 방식, 규칙이 들어간다.
- **들어가지 않는 것**: 내 컴퓨터와 회사에 딸린 것(폴더, 연결, 티켓과 배포 설정, 단축키, 언어), 허락을 푸는 설정(`skipPermissions`, `autoAllow`, `allowRules`), 배경 사진, 규칙이 답한 횟수.
- **가져오기**는 파일을 읽어 지금과 다른 값과 새 규칙을 먼저 보여 주고, 적용을 눌러야 바꾼다. 위의 빠지는 것들은 파일에 적혀 있어도 버린다. 들어온 규칙은 꺼져 있다.

## 파일

전부 `~/.julgi/` 아래의 글 파일이다. 대화 자체는 여기에 없고 Claude Code가 `~/.claude/`에 갖고 있다.

| 파일 | 담긴 것 |
|---|---|
| `config.json`, `layout.json` | 설정, 칸과 열어 둔 세션 |
| `threads.json`, `threads/` | 줄기와 그 기억, 세션 요약 |
| `brain/`, `brain/history/`, `brain/retired/` | 브레인 노트, 고치기 전 것, 내린 것 |
| `prefs.md` | 선호 노트를 묶어 세션에 붙이는 글 |
| `changes.json` | 폴더마다의 변경, 브리핑, 걸러 읽은 결과, 답마다 찍어 둔 상태 |
| `MAP.md`, `map.json` | 레포 지도 |
| `tasks.json`, `tasks/` | 일감과 결과 |
| `reviews.json` | 점검 기록. 판마다 잰 값과 손댄 것 |
| `activity.jsonl`, `routes.jsonl`, `misroutes.jsonl` | 한 일, 보낸 곳, 틀려서 옮긴 사례 |
| `plugin/`, `grown/`, `bin/julgi` | Julgi의 스킬, Julgi가 만든 스킬, 세션이 쓰는 명령 |
| `skill-history/` | 다듬기 전의 스킬 글 |
| `pr-seen.json`, `jira-seen.json`, `jira-news.json` | PR과 티켓의 지난 형편. 견줘서 새로 생긴 일만 알린다. 아직 안 본 티켓 소식 |
| `run-seen.json` | 내 CI 실행의 지난 상태. 끝난 것을 알아채는 데 쓴다 |
| `argo-seen.json` | 이어진 Argo CD 앱의 지난 sync와 health. 나빠진 것을 알아채는 데 쓴다 |
| `bots/list.json`, `bots/<id>/MEMORY.md` | 봇: 이름, 얼굴, 역할, 일하는 폴더, 깨우는 일, 하루 상한, 최근에 한 일. 그리고 봇마다 스스로 고쳐 적는 기억 |
| `rules.json` | 대신 답하기 규칙: 이름, 지켜보는 상황, 보내는 말, 답한 횟수 |
| `background.txt` | 배경 사진. 줄인 그림이 글로 담겨 있다 |
| `triage.json` | 끝난 답마다 내가 필요했는지와 그 이유 |
| `progress.json` | 줄기마다 목표, 한 것, 남은 것, 막힌 것 |
| `seen.json` | 마지막으로 Julgi를 본 때. 브리핑이 쓴다 |
| `tickets.json` | 세션과 Jira 티켓의 연결 |
| `session-tickets.tsv` | 세션마다 이어진 티켓과 그 티켓의 지금 Jira 상태. 세션의 julgi 명령이 읽는다 |
| `jira-files/` | 열어 본 티켓에 붙은 그림. 세션이 읽을 수 있게 둔다 |
| `bugs.json` | 한꺼번에 맡긴 버그들과 각각의 진행 |
| `remote-token` | 폰용 화면의 토큰. 지우면 새로 만든다 |
| `hold/` | 터미널을 쥐고 있는 지킴이 프로세스들의 소켓. 터미널 하나에 하나. Julgi가 죽거나 새 빌드로 바뀌어 꺼져 있는 동안에도 세션은 여기서 계속 돈다 |
| `running.json` | 지금 일하는 중인 세션들. 다음에 켤 때 끊긴 세션을 이어 가게 하려고 읽는다 |
| `worktrees/` | 일감용 워크트리 |

## 아직 안 된 것

- 보낸 말은 되돌릴 수 없다.
- 조율은 읽기와 작은 고치기로만 돌려 봤다.
- 점검은 Julgi가 켜져 있을 때만 돈다. 꺼져 있었으면 다음에 켰을 때 돈다.
- 스킬을 만들고 다듬는 세션은 아직 실제로 끝까지 돈 적이 없다.
- 폰 화면은 보낼 곳을 알아서 고르지 않고, 제 알림이 없다. 폰으로 가는 알림은 `notifyCommand`로 보낸다.
- GitLab과 Jira는 문서에 나온 API 모양에 맞춰 만들었고, 실제 계정으로는 아직 확인하지 못했다.
- 자동 테스트가 거의 없다. `scripts/` 아래 검사 스크립트 셋, Rust 단위 시험과 실제 실행 파일을 터미널 지킴이로 띄워 보는 시험, 그리고 `JULGI_SELFTEST=1 npm run tauri dev`로 도는 앱 안 점검뿐이다(`JULGI_SELFTEST_HOLD=1`을 더해 두 번 띄우면 앱보다 오래 산 터미널에 다시 붙는지 본다).
- 서명된 설치 파일, macOS 밖의 지원이 없다.
