---
name: julgi-sql
description: 환경마다 사람이 따로 돌려야 하는 DDL·DML(테이블·컬럼 변경, 데이터 보정 SQL)을 쓰거나 돌렸을 때 이 레포의 SQL 장부에 남긴다. 스키마를 바꾸는 코드를 고쳤을 때, 사용자에게 "이 SQL을 dev/prod에 돌려 주세요"라고 할 때, SQL을 실제로 환경에 돌린 뒤, 머지·릴리스·배포 직전, 사용자가 "이번 릴리스 SQL 뭐 있지", "어디까지 돌렸지"라고 할 때 쓴다. Flyway 같은 마이그레이션 도구가 SQL을 돌리는 레포에서는 쓰지 않는다.
---

# SQL 장부

코드는 머지하면 배포되지만 SQL은 환경마다 사람이 돌린다. 그래서 "어디에 무엇까지 돌렸는지"가 대화에만 남았다가 사라진다.
장부는 레포마다 하나이고, 다음 릴리스(next) 아래에 모였다가 릴리스 때 버전으로 묶인다. 장부는 코드 레포가 아니라 ~/.julgi에 있다.

## 담기: SQL을 내놓을 때마다

```sh
~/.julgi/bin/julgi sql add --before "member.score 컬럼 추가 (새 코드가 읽는다)" <<'SQL'
ALTER TABLE member ADD COLUMN score INT NOT NULL DEFAULT 0;
SQL
```

- `--before`: 코드 배포 전에 돌아야 하는 것(새 코드가 기대하는 컬럼·테이블). `--after`: 배포 뒤에 돌 것(옛 컬럼 지우기, 데이터 보정). 모르면 생략한다.
- 설명에는 무엇을, 왜를 한 줄로 쓴다. 순서가 중요하면 돌릴 순서대로 담는다.
- Julgi는 답에 나온 SQL 블록을 "확인 전"으로 알아서 줍기도 한다. 그래도 직접 담으면 시점과 설명이 붙어 더 쓸모 있다. 주운 것이 맞으면 `julgi sql ok <id>`, 버린 안이면 `julgi sql drop <id>`.
- 파일(`psql -f x.sql`)이나 도구로 바로 돌린 SQL은 자동으로 주워지지 않거나 내용 없이 "실행 감지됨"으로만 남을 수 있다. 환경에 SQL을 돌린 차례에 직접 `julgi sql add`로 담고 바로 `mark`한다.
- 장부는 레포마다 하나이고, `julgi sql`은 지금 폴더의 레포 장부에 적는다. 다른 레포의 DB에 대한 SQL이면 그 레포 폴더에서 부른다: `(cd ../그-레포 && ~/.julgi/bin/julgi sql add …)`.
- 실제로 돌린 문장에 접속 문자열, 비밀값, 환경 설정 전체(`\set`, 세션 변수, 접속 대상)가 들어 있으면 그대로 담지 않는다. SQL 문장만 남겨 다른 환경에서도 다시 돌릴 수 있는 형태로 바꿔 담는다.

## 돌린 뒤

```sh
~/.julgi/bin/julgi sql mark q1a2b dev
```

SQL은 이 스킬이 돌리지 않는다. 레포가 정한 DB 접속 절차(사용자 확인 뒤 실행)를 그대로 따르고, 실제로 돌린 것만 mark한다. 잘못 적었으면 `julgi sql unmark <id> <환경>`으로 지운다. 사용자는 같은 장부를 ⌘U → CI·배포 → SQL 화면에서 보고 표시한다.

## 보기

```sh
~/.julgi/bin/julgi sql status        # 버전별·환경별 적용 여부와 SQL 원문
~/.julgi/bin/julgi sql bundle        # next의 SQL을 돌릴 순서대로 (릴리스 문서에 붙일 것)
~/.julgi/bin/julgi sql bundle v3.21.0
```

## 릴리스 때

머지·태그·배포를 하기 전에 `julgi sql status`를 보고, 대상 환경에 안 돌린 "배포 전" SQL이 있으면 사용자에게 먼저 말한다.
릴리스 버전이 정해지면 `julgi sql cut v3.21.0`으로 next를 그 버전으로 묶는다.

## 하지 않는 것

- 접속 정보, 비밀번호, 토큰을 장부에 넣지 않는다.
- SELECT처럼 읽기만 하는 SQL은 담지 않는다.
