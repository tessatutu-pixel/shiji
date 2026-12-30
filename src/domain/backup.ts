/**
 * 备份、恢复与导出。
 *  - JSON：完整备份，包含全部九类数据对象，可原样恢复；
 *  - CSV：活动、原始消息、计划三张表，供表格软件或其他工具使用。
 */

import { CATEGORIES, activitiesSorted, emptyDatabase, messagesSorted } from './db';
import { planIdOfActivity } from './compare';
import { planVersions } from './plans';
import { parseMeta, type SyncMeta, type SyncState } from './sync';
import { tagsOfActivity } from './tags';
import { MINUTE, dayKey, formatClock } from './time';
import { COLLECTIONS, type CollectionName, type Database, type TimeSource } from './types';

export const BACKUP_APP = 'shiji';

export interface BackupFile {
  app: typeof BACKUP_APP;
  schemaVersion: 1;
  exportedAt: string;
  data: Database;
  /** 同步信息（删除标记等，见 sync.ts）。旧版本导出的文件没有这一项。 */
  sync?: SyncMeta;
}

/**
 * 导出完整备份。带上 meta 时，文件里同时保存同步信息，可用于「合并导入」和多设备同步；
 * 同步用的文件与备份文件是同一种格式。compact 去掉缩进，用于需要通过网络传输的场合。
 */
export function exportBackup(db: Database, now: number, meta?: SyncMeta, options: { compact?: boolean } = {}): string {
  const file: BackupFile = { app: BACKUP_APP, schemaVersion: 1, exportedAt: new Date(now).toISOString(), data: db };
  if (meta) file.sync = meta;
  return options.compact ? JSON.stringify(file) : JSON.stringify(file, null, 2);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const COLLECTION_LABEL: Record<CollectionName, string> = {
  messages: '原始消息',
  activities: '活动',
  plans: '计划',
  planVersions: '计划版本',
  planActivityRelations: '计划关联',
  categories: '基础分类',
  tags: '标签',
  activityTagRelations: '标签判断',
  savedAnalyses: '分析视图',
};

/** 每类记录必须具备的字段及其检查。 */
const REQUIRED: Partial<Record<CollectionName, Record<string, (v: unknown) => boolean>>> = {
  messages: { text: (v) => typeof v === 'string', sentAt: isNumber },
  activities: {
    name: (v) => typeof v === 'string',
    end: isNumber,
    start: (v) => v === null || isNumber(v),
    messageIds: Array.isArray,
  },
  plans: { name: (v) => typeof v === 'string', start: isNumber, end: isNumber },
  planVersions: { planId: (v) => typeof v === 'string', seq: isNumber, start: isNumber, end: isNumber, savedAt: isNumber },
  planActivityRelations: { planId: (v) => typeof v === 'string', activityId: (v) => typeof v === 'string' },
  tags: { name: (v) => typeof v === 'string' },
  activityTagRelations: {
    activityId: (v) => typeof v === 'string',
    tagId: (v) => typeof v === 'string',
    status: (v) => v === 'yes' || v === 'no',
  },
  savedAnalyses: { name: (v) => typeof v === 'string', filter: isObject, range: isObject },
};

/**
 * 解析并校验备份文件。格式不对时抛出带有具体原因的错误，不会返回残缺数据。
 * 指向不存在记录的关系会被丢弃，其余内容原样保留。
 */
export function parseBackup(text: string): Database {
  return parseBackupFile(text).db;
}

/** 同 parseBackup，并一并读出文件里的同步信息（没有时为空）。 */
export function parseBackupFile(text: string): SyncState {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('不是有效的 JSON 文件');
  }
  if (!isObject(file) || file.app !== BACKUP_APP) throw new Error('不是时迹的备份文件');
  if (file.schemaVersion !== 1) throw new Error(`不支持的备份版本：${String(file.schemaVersion)}`);
  if (!isObject(file.data)) throw new Error('备份文件缺少数据部分');

  const db = emptyDatabase();
  for (const name of COLLECTIONS) {
    const table = file.data[name];
    if (table === undefined) continue;
    if (!isObject(table)) throw new Error(`「${COLLECTION_LABEL[name]}」数据格式不正确`);
    const checks = REQUIRED[name] ?? {};
    for (const [id, record] of Object.entries(table)) {
      if (!isObject(record) || record.id !== id) throw new Error(`「${COLLECTION_LABEL[name]}」中有一条记录缺少正确的 id`);
      for (const [field, ok] of Object.entries(checks)) {
        if (!ok(record[field])) throw new Error(`「${COLLECTION_LABEL[name]}」中有记录的「${field}」字段不正确`);
      }
    }
    (db as unknown as Record<string, unknown>)[name] = table;
  }

  // 两个基础分类是固定的，始终以内置定义为准。
  db.categories = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

  const keep = <T>(table: Record<string, T>, ok: (r: T) => boolean) => Object.fromEntries(Object.entries(table).filter(([, r]) => ok(r)));
  db.activityTagRelations = keep(db.activityTagRelations, (r) => r.activityId in db.activities && r.tagId in db.tags);
  db.planActivityRelations = keep(db.planActivityRelations, (r) => r.activityId in db.activities && r.planId in db.plans);
  db.planVersions = keep(db.planVersions, (v) => v.planId in db.plans);
  return { db, meta: parseMeta(file.sync) };
}

// ---------- CSV ----------

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** 带 UTF-8 BOM，表格软件可直接识别中文。 */
export function toCSV(header: string[], rows: unknown[][]): string {
  return '\uFEFF' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const stamp = (t: number | null) => (t === null ? '' : `${dayKey(t)} ${formatClock(t)}`);

const SOURCE_LABEL: Record<TimeSource, string> = {
  explicit: '消息中写明',
  inferred: '系统推算',
  manual: '手动修改',
  unknown: '未知',
};

export const timeSourceLabel = (s: TimeSource) => SOURCE_LABEL[s];

export function activitiesCSV(db: Database): string {
  const header = ['ID', '活动名称', '开始时间', '结束时间', '时长(分钟)', '基础分类', '标签', '开始时间来源', '结束时间来源', '备注', '原始消息', '关联计划'];
  const rows = activitiesSorted(db).map((a) => {
    const planId = planIdOfActivity(db, a.id);
    return [
      a.id,
      a.name,
      stamp(a.start),
      stamp(a.end),
      a.start === null ? '' : Math.round((a.end - a.start) / MINUTE),
      a.categoryId ? db.categories[a.categoryId]?.name ?? '' : '未分类',
      tagsOfActivity(db, a.id).map((t) => t.name).join('；'),
      SOURCE_LABEL[a.startSource],
      SOURCE_LABEL[a.endSource],
      a.note,
      a.messageIds.map((id) => db.messages[id]?.text ?? '').filter(Boolean).join(' / '),
      planId ? db.plans[planId]?.name ?? '' : '',
    ];
  });
  return toCSV(header, rows);
}

export function messagesCSV(db: Database): string {
  const header = ['ID', '发送时间', '类型', '原文'];
  const rows = messagesSorted(db).map((m) => [m.id, new Date(m.sentAt).toISOString(), m.kind === 'marker' ? '重置起点' : '活动记录', m.text]);
  return toCSV(header, rows);
}

export function plansCSV(db: Database): string {
  const header = ['ID', '计划名称', '计划开始', '计划结束', '预留时长(分钟)', '预计耗时(分钟)', '基础分类', '标签', '备注', '是否完成', '是否已删除', '原始开始', '原始结束', '修改次数'];
  const rows = Object.values(db.plans)
    .sort((a, b) => a.start - b.start)
    .map((p) => {
      const versions = planVersions(db, p.id);
      const first = versions[0];
      return [
        p.id,
        p.name,
        stamp(p.start),
        stamp(p.end),
        Math.round((p.end - p.start) / MINUTE),
        p.estimateMin ?? '',
        p.categoryId ? db.categories[p.categoryId]?.name ?? '' : '',
        p.tagIds.map((id) => db.tags[id]?.name ?? '').filter(Boolean).join('；'),
        p.note,
        p.done ? '是' : '否',
        p.deletedAt === null ? '否' : '是',
        first ? stamp(first.start) : '',
        first ? stamp(first.end) : '',
        Math.max(0, versions.length - 1),
      ];
    });
  return toCSV(header, rows);
}
