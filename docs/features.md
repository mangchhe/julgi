# Julgi features

Everything Julgi does, by area. The [README](../README.md) shows the main screens; this page is the full tour. Settings, files and what Julgi grants its sessions are in the [reference](reference.md).

English · [한국어](features.ko.md)

- [Sending work](#sending-work)
- [Knowing whose turn it is](#knowing-whose-turn-it-is)
- [Bots](#bots)
- [Auto-reply](#auto-reply)
- [Sessions and panes](#sessions-and-panes)
- [Code review](#code-review)
- [Pull requests](#pull-requests)
- [CI and deploys](#ci-and-deploys)
- [Tickets](#tickets)
- [Memory](#memory)
- [Work across repos](#work-across-repos)
- [Housekeeping](#housekeeping)
- [Numbers](#numbers)
- [The rest](#the-rest)

## Sending work

- **Say it in `⌘L`.** Type what you want and press Enter. A model reads the message and picks the session that was already doing that work, or opens a new one in the right repo. `⌥⌘L` opens the same box and starts macOS Dictation, so you can say it out loud.
- **Start a new project.** Write that you are starting a new project and a row offers a new folder under your repo root, with a name you can change. Enter twice makes the folder, runs `git init` and opens the session there.
- **Paste a picture.** An image pasted into the send box goes to the session with the message.
- **The draft stays.** Close the box mid-sentence and the text is still there next time; it is cleared when you send.
- **Hand-off without losing your place.** A session that has grown too large writes a brief and a fresh session takes over in the same pane, with the earlier screen still above it.
- **A name that stays.** A session keeps the first name Julgi gave it. When its work moves to a new topic, the topic shows in `⌘I` (and on hover over the pane title), a line in `⌘Y` records it, and routing matches on it. `⌘I` also lists what the session did this turn: how many reads, searches, edits and commands, and the last six.
- **Branch off.** `⌘⇧O` copies the whole conversation into a new session in the next pane, `⌥⌘⇧O` carries only a brief; the original keeps going.
- **Sessions can pass work on.** A session can hand a message to another stem or start a new one through the `julgi` command.

## Knowing whose turn it is

- **My turn (`⌘J`).** Every session waiting on you, oldest first, with the question it ended on. Answer there without opening the session. PRs, tickets, failed CI runs and review requests that need you are in the same queue.
- **Only called when needed.** When a session finishes, a small model reads the reply. A question or a decision brings it up; a plain "done" stays quiet and is collected in the briefing.
- **Continues when the limit resets.** A session that stops on a usage limit is told to continue at the reset time written in its reply. On the phone it shows "Usage limit · continues at …".
- **Sessions outlive the app.** Each terminal is held by a small helper process, not by the app. When Julgi crashes or is replaced by a new build, sessions keep working; open Julgi again and it attaches to them with the screen as it was.
- **Continues after a quit.** Quitting Julgi yourself (`⌘Q`) ends its sessions, and so does a shutdown. Sessions that were working then are told to continue from where they stopped when Julgi is opened again within 30 minutes. Each one is listed in `⌘Y`; turn it off in `⌘,`.
- **A push to your phone.** Put a shell command in `⌘,` → Notifications and Julgi runs it whenever it notifies that a session is your turn, with the title in `$JULGI_TITLE` and the text in `$JULGI_BODY`. One line with a push tool such as ntfy or a chat webhook is enough; the session name goes to that tool. With the box empty, one button sets it up for ntfy: it makes a topic only you know and shows a QR code to subscribe from the phone.
- **Stalls are flagged.** A session that stops mid-work, or runs one request for too long, is pointed out.
- **Briefing (`⌘⇧B`).** Come back after a while and one screen shows what is waiting, news on PRs and tickets, where each piece of work stands, and what Julgi did meanwhile.
- **Progress per stem.** Goal, done, left and blocked for each piece of work, kept up to date as sessions reply.

## Bots

A bot is **a role, the things that wake it, and a memory**. When one of those things happens, Julgi opens a new session with the bot's role and its memory so far, and the session rewrites the memory before it finishes.

- **Wakes.** A scheduled time (`weekdays 09:00`), ticket news (assigned, mention, comment, status change), a review request, an outside event. One bot can have several.
- **Outside events.** Any tool can queue one from a terminal with `~/.julgi/bin/julgi event <name> "title"` (body on standard input). That one line connects a chat app, mail, a calendar or cron.
- **Memory.** Each bot has `~/.julgi/bots/<id>/MEMORY.md`. It is read on waking and rewritten at the end with only what the next run needs.
- **When it has a question** it shows up in My turn (`⌘J`) like any session. Auto-reply rules apply to it too.
- **No leaks.** Each bot has a daily limit and never wakes twice for the same thing. Each wake is listed in `⌘Y`, and `⌘,` → Bots shows recent runs and their sessions.
- **Faces.** Each bot has a face (a built-in picture or your own), shown large on a tinted tile in the Bots section of the list and in front of the sessions it opened. Each line in that section says the state: needs you, working, waiting to wake, off. Clicking it goes to that session. Auto-reply moved to a small button at the right of the bottom row.
- Text carried by an event is read as data only, and hard-to-undo actions happen only when the role says so.

## Auto-reply

A rule is this: **in this situation, send this message.** When a session finishes a reply and the reply clearly matches the situation of a rule that is on, Julgi sends the rule's message to the session for you.

<img src="images/bots.png" alt="The Auto-reply tab in settings: two rules, each with a name, what it does, the situation it watches for and the message it sends" width="760" />

- Two rules come registered and switched off: one answers "shall I go on?", one asks a session to verify work it reported as done. Add your own in `⌘,` → Auto-reply.
- Each rule has a name and a count of how often it answered. Faces belong to bots.
- No rule answers a question that asks you to choose between options, waits for information from you, follows a failure, or is about something hard to undo (push, merge, deploy, delete).
- At most three rule messages in a row go to one session. Each one is listed in `⌘Y`.

## Sessions and panes

- **Sidebar.** Open sessions keep their order and number (`⌘1`–`⌘9`); a dot shows the state, and one line shows the repo, PR and ticket. A pane whose session waits on you has its top line in the waiting color even when you are in another pane. Sleeping sessions are grouped by stem and repo below.
- **Closed the wrong one?** With nothing typed, `⌘K` lists the sessions you just put to sleep first, so `⌘K`, Enter brings the last one back.
- **Find by what was said (`⌘K`).** The finder matches session names, topics, repos and branches, and also what was said inside the conversations of the last 60 days. Type a phrase you remember and the session where it came up is listed, marked "said in the conversation". A pasted link or session ID finds every session it appeared in.
- **A worktree per session (optional).** Turn it on in `⌘,` and a session opened with `⌘N` or `⌘K` starts in its own worktree (branch `julgi/<id>`), so several sessions can change one repo at once. A worktree with no changes is removed when its stem is finished.
- **Sessions run by scripts are kept apart.** Sessions started by `claude -p` or the SDK are folded into one group at the bottom, or hidden, and Julgi's own work skips them. Julgi tells them by the `entrypoint` Claude Code writes into the transcript.
- **Panes.** Sessions waiting on you are brought into panes and the pane count follows the window. Pin a pane (`⌘⇧P`) to keep it.
- **Finished work leaves.** When a stem is marked done its panes close and are not restored at next launch.
- **In the terminal.** `⌘`-click a file path to read it inside Julgi (markdown is rendered, `a.ts:42` jumps to the line, pictures such as a screenshot the session saved are shown), `⌘↑` / `⌘↓` jump between your own messages, `⌘F` finds text, the pane header shows the model the last reply came from (in the accent color when it differs from most open sessions, which the list also notes), `⌘⇧C` copies a code block from the recent replies (taken from the transcript, so wrapped lines come out whole), and a shell for the session's repo opens with `⌘T`.
- **Files and the git graph, without leaving.** Click the repo name in a pane header (or the folder in `⌘I`) to open that repo: a folder tree with a finder on the left, the file on the right. The finder matches file names and also searches the text of every file in the repo, jumping to the line; ⌘-click a word in a file to search the repo for it. `E` edits a text file with line numbers and syntax colors, and `⌘S` saves it (while typing, words already in the file are suggested and `Tab` inserts one); a save is refused if the file changed meanwhile. `+` makes a new file, and `⌘F` finds text in the open file (while editing it can also replace, one at a time or all). An open file can be renamed or moved to the Trash from the header. ⌘-clicking a `localhost` address in a terminal shows that page inside Julgi (reload with `R`, open in the browser with `O`); other addresses still open in the browser.

Typing `ssh` in `⌘K` lists the hosts in `~/.ssh/config` (or type `ssh user@host`) and opens a terminal pane connected to that machine. It is a terminal only: Julgi does not track the state of a Claude session running on the remote machine. `G` shows the git graph of every branch and tag instead of the file; click a commit to see what it changed and, from there, switch to that branch (or commit), branch from it, cherry-pick it onto the current branch, or create a revert commit. Anything that changes the repo takes two presses; on a conflict Julgi shows what git said and cleans up the half-done operation. The same graph is in `⌘G` → Git when a repo is opened.

`⌘G` → **Village** shows the same thing as a picture: a house per repo, a villager per open session. Villagers waiting for you stand in the plaza, working ones hammer in front of their house, resting ones just stand there. Click a villager to go to that session. On the phone the same picture is under Sessions → Village.
- **Resizing keeps the prompt at the bottom.** When a pane grows, earlier lines are pulled down instead of leaving empty rows under the input.
- **Fewer permission prompts.** Optionally let read-only commands, or tests and builds too, through without asking. The install script signs the app so macOS remembers folder access across updates.

## Code review

- **`⌘E`** shows what the session changed: everything, one reply at a time, or commit by commit on a graph.
- **The range is the session's own.** Julgi snapshots the repo at each reply, so the diff is what this session did, not everything on the branch. If the session moved to a worktree, the review follows it there.
- **Briefing and second read.** A summary of what changed and why, then a larger model rereads the change and marks bugs, risks and open questions.
- **Tell the session.** Click a line to send a comment about it to the session.
- **Undo one reply.** Pick a reply in the history and press `u` twice: only what that reply changed is taken back out of the working folder, and later changes stay. If the same lines changed again afterwards nothing is touched. The state before the undo is kept, and the message says how to bring it back.

## Pull requests

- GitHub PRs and GitLab MRs open inside Julgi: diff, line comments and replies, CI, reviews.
- Comment, approve, request changes, merge, close.
- **Failed checks go to the session.** When CI fails on a PR, one button in the PR view tells the session that opened it which checks failed and asks it to fix them.
- **Review comments go to the session.** One button collects what reviewers wrote (line comments, change requests, comments) and hands it to the session that opened the PR, to fix or to say why not.
- Julgi watches your PRs and the ones your sessions opened, and tells you when CI breaks, someone comments or a review lands. A sleeping session is woken when its PR has news.

## CI and deploys

<img src="images/run.png" alt="The Work page showing my CI runs on the left and the selected pipeline as a stage diagram with each job's state and time" width="760" />

- **CI runs without the browser.** The runs you started, including a deploy after a merge, are listed in `⌘U` with each job's state and time. GitLab pipelines are drawn stage by stage.
- **Failed jobs.** The end of the log is shown, and one button hands it to a session to fix. A failed run also goes to `⌘J`.
- **Deploy status.** If you use Argo CD, the apps that belong to your repos show sync and health, whether the commit you are on has been deployed, and the history of deploys with each one's image tag and commit. Read-only, through the `argocd` CLI.

## Tickets

- **Work page (`⌘U`).** Jira tickets by group, bugs listed apart from the rest, each with whose move it is: a session waiting on you, CI failed, approved and ready to merge, merged and time to move the ticket, or not started.
- **Start from a ticket.** A new worktree and branch, a session briefed with the ticket and its images, and the ticket moved to In Progress. A ticket that already has a session opens that session.
- **Ticket news on the session.** A new comment, a status change or an @mention shows on the session's row and in `⌘J`, with who wrote it. Bot comments can be kept quiet.
- **Hand over all bugs.** One button gives every bug to a session that diagnoses and stops; you choose "fix it" or "hold" in `⌘J`.
- **Moving the ticket along.** When the PR goes up or merges, Julgi offers to move the ticket. A session can check and move its own ticket with `julgi ticket`.
- **When a ticket ends.** The session is marked and offered for closing.

## Memory

- **Stems.** Sessions doing the same work are joined into one stem, with a memory that carries over hand-offs.
- **Brain.** Decisions, pitfalls and facts worth keeping are saved when work ends and attached to new work that needs them.
- **Preferences.** When you correct a session ("from now on…", "don't…"), Julgi turns it into a rule every later session follows.
- **Skills that grow.** Work you repeat becomes a skill; skills you use are refined from how they were used. Click a skill in `⌘G` → Skills to read it.

## Work across repos

- **Repo map.** Julgi draws a map of your repos so a session can find its way into another one.
- **Coordinator.** Work that spans repos gets a lead session that splits it into tasks, each in its own worktree, and collects the results.

## Housekeeping

- Idle sessions are put to sleep, and woken when you pick them or their PR has news.
- A daily and a weekly pass tidy stems, brain notes and skills.
- Everything Julgi did on its own is listed in `⌘Y`. Sessions are never deleted, and each automatic behavior can be turned off in `⌘,`.

## Numbers

- **Token usage (`⌘⇧U`).** Tokens by day, model, project and session, counted from Claude Code's transcripts.
- **Usage limits and accounts.** The status bar shows Claude's 5-hour and weekly limits and, if you use Codex CLI, Codex's, read from the last values it wrote to its transcripts. Hovering a bar names the account; `⌘,` → Agents lists the signed-in Claude and Codex accounts (email and plan, read from local files).
- **Statistics (`⌘G`).** How often replies end in a question, how much of what you say is only approval, whether routing picked the right session, and what was done for you: questions rules answered and sessions run by scripts.

## The rest

- **Settings (`⌘,`)** are grouped: basics, what Julgi does, outside services, the rest. Each connection (GitHub, GitLab, Jira, Argo CD) is set up there.
- **Themes.** Eleven, including Tokyo Night, Catppuccin Mocha, Dracula and Nord, each with its own terminal colors. Panes can float as rounded cards with a gap between them (`⌘,` → Appearance); the pane you are in and panes waiting on you are then marked by their border.
- **From your phone.** A small web view, reachable only inside your Tailscale network, to answer and send work. A working session shows its steps as they happen: what it reads, runs and edits. Tap **Terminal** to watch that session's terminal live and press keys such as esc and the arrows. While you watch, the terminal is redrawn at the phone's width; the Mac's terminal takes that width too, with a note in its corner, and touching Julgi on the Mac gives it back its size. The summary also shows the last lines of a working session's screen as "On screen now". When a session asks for permission or asks a question, its choices are buttons, on Home too; a tap is refused if the question changed in the meantime. A working session has a two-tap **Stop**, a session with edits has **Changes** (a per-file diff), sleeping sessions can be woken from the Sessions tab, a photo can be attached to an answer (it is saved on the Mac and its path goes into the answer), and **More** sends /compact, a model switch or a mode switch.
- **Languages.** English and Korean; it follows the system language.
