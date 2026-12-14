---
name: julgi-sql
description: Records DDL/DML that a person has to run on each environment by hand (table or column changes, data fix SQL) in this repo's SQL ledger. Use when you change code that changes the schema, when you tell the user "run this SQL on dev/prod", after SQL was actually run on an environment, right before a merge, release or deploy, and when the user asks "what SQL is in this release" or "where have we run it". Not for repos where a migration tool such as Flyway runs the SQL.
---

# SQL ledger

Code ships when it is merged, but SQL is run by a person on each environment, so "what has been run where" lives only in a conversation and gets lost.
There is one ledger per repo. SQL collects under the next release (next) and is grouped into a version at release time. The ledger lives in ~/.julgi, not in the code repo.

## Add: every time you hand out SQL

```sh
~/.julgi/bin/julgi sql add --before "add member.score (the new code reads it)" <<'SQL'
ALTER TABLE member ADD COLUMN score INT NOT NULL DEFAULT 0;
SQL
```

- `--before`: must run before the code is deployed (columns or tables the new code expects). `--after`: runs after the deploy (dropping old columns, data fixes). Leave it out if unsure.
- Describe what and why in one line. If order matters, add them in the order they must run.
- Julgi also picks up SQL blocks from replies on its own as "to confirm". Adding it yourself is still better because it carries the timing and the reason. If a picked one is right, `julgi sql ok <id>`; if it was a discarded idea, `julgi sql drop <id>`.
- SQL you ran straight from a file (`psql -f x.sql`) or a tool may not be picked up, or only as "run detected" with no content. In the turn where you run SQL on an environment, add it yourself with `julgi sql add` and `mark` it right away.
- There is one ledger per repo, and `julgi sql` writes to the ledger of the repo you are in. For SQL against another repo's database, call it from that repo's folder: `(cd ../that-repo && ~/.julgi/bin/julgi sql add …)`.
- If the statement you actually ran carries a connection string, a secret or the whole environment setup (`\set`, session variables, the target to connect to), do not add it as it is. Keep only the SQL, in a form that can be run again on another environment.

## After running it

```sh
~/.julgi/bin/julgi sql mark q1a2b dev
```

This skill does not run SQL. Follow the repo's own database procedure (run after the user confirms) and mark only what was actually run. If a mark was wrong, remove it with `julgi sql unmark <id> <env>`. The user sees and marks the same ledger in ⌘U → CI & deploys → SQL.

## Read

```sh
~/.julgi/bin/julgi sql status        # per version and environment, with the SQL
~/.julgi/bin/julgi sql bundle        # the SQL under next, in run order (for the release notes)
~/.julgi/bin/julgi sql bundle v3.21.0
```

## At release

Before a merge, tag or deploy, read `julgi sql status`; if "before deploy" SQL has not been run on the target environment, tell the user first.
Once the release version is known, `julgi sql cut v3.21.0` groups next into that version.

## Do not

- Put connection details, passwords or tokens in the ledger.
- Add read-only SQL such as SELECT.
