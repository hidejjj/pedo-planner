import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 편집기 서버 설정. 실서버로 옮길 때는 환경 변수로 바꾼다. */
export const config = {
  port: Number(process.env.PORT ?? 2590),
  host: process.env.HOST ?? '127.0.0.1',
  databaseUrl: process.env.DATABASE_URL ?? 'postgres:///pedo_planner',
  /** 첨부 원본(Git 제외) */
  uploadDir: process.env.UPLOAD_DIR ?? path.join(ROOT, 'var', 'uploads'),
  /** DB 백업(Git 제외). 하루 한 번, 최근 14개 보관 */
  backupDir: process.env.BACKUP_DIR ?? path.join(ROOT, 'var', 'backups'),
  backupKeep: Number(process.env.BACKUP_KEEP ?? 14),
  /** md 내보내기(이 저장소 Git으로 추적, AI가 읽는 곳) */
  contentDir: process.env.CONTENT_DIR ?? path.join(ROOT, 'content'),
  /** 마지막 저장 뒤 이만큼(분) 조용하면 content/를 자동 커밋. 0이면 끔 */
  autoCommitMinutes: Number(process.env.AUTO_COMMIT_MIN ?? 10),
  /** 이전 판은 이 간격(분)마다 한 장 남긴다 */
  revisionGapMinutes: Number(process.env.REVISION_GAP_MIN ?? 10),
  /** 첨부 한 개 최대 크기(MB) */
  uploadMaxMb: Number(process.env.UPLOAD_MAX_MB ?? 50),
  /** 화면·md에 쓰는 시간대 */
  timeZone: process.env.TZ_DISPLAY ?? 'Asia/Seoul',
};
