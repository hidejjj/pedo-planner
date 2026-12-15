# 기획 편집기 (pedo-planner)

천년패도(게임 저장소 `/Users/hidejj/Code/pedo`)의 기획 문서를 쓰는 전용 편집기다. 노션을 대신한다. 게임과 코드·DB·Git을 공유하지 않는다.

## 구조

- `server/` Node.js + Express 5 + PostgreSQL(`pedo_planner`). 포트 2590, 127.0.0.1만.
- `web/` Vite + Tiptap 3(바닐라 TS). 포트 5190. `/api`·`/files`는 서버로 넘긴다.
- `migrations/` 순서대로 적용하는 SQL. 서버가 켜질 때 자동 적용.
- `content/` 문서를 md로 내보낸 결과. **이 저장소 Git으로 추적**하고, 마지막 저장 뒤 10분 조용하면 서버가 `content/`만 자동 커밋한다(`문서: …`).
- `var/` 첨부 원본(`uploads/`)과 DB 백업(`backups/`, 하루 한 번, 14개). Git 제외.

## 규칙

- 원본은 DB다. `content/`의 md는 결과물이라 직접 고치지 않는다(다음 저장 때 덮어쓴다).
- 저장은 자동 저장(입력 멈춘 뒤 1초). 같은 requestId 재전송은 한 번만 반영, 판 번호가 다르면 409로 덮어쓰기를 막는다.
- 그룹은 대그룹 → 중그룹 두 단계, 문서는 중그룹 안에 여러 장. 삭제는 휴지통(되살리기 가능).
- 화면 글은 한글로 쓴다. 상태 이모지는 ✅ 🚫 🔄 ⏳ ❓ ⚠️ 📌 일곱 개만.
- 코드 커밋은 `content/` 자동 커밋과 섞지 않는다.

## 실행

```sh
npm install
npm run db:create   # 처음 한 번
npm run dev         # 서버 2590 + 화면 5190 → http://127.0.0.1:5190
npm run typecheck
npm test            # md 변환 시험
```
