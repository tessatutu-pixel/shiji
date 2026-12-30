/**
 * 数据模型。
 *
 * 三条分离原则直接体现在类型上：
 *  - 原始数据（RawMessage）与后续解释（Activity）分离；
 *  - 计划（Plan / PlanVersion）与实际执行（Activity）分离，二者只通过 PlanActivityRelation 关联；
 *  - 稳定的基础分类（Category）与按需生长的分析标签（Tag）分离。
 *
 * 项目（Project）是第三个独立的维度：它管的是具体的交付目标、截止时间和时间投入，
 * 不替代分类和标签。计划和活动各自带一个可选的 projectId 指向它。
 */

export type ID = string;

/** 时间戳一律为本地时钟对应的 epoch 毫秒。 */
export type Timestamp = number;

// ---------- 原始消息 ----------

export interface RawMessage {
  id: ID;
  /** 用户输入的原文，写入后永不修改。 */
  text: string;
  /** 发送时刻（精确到毫秒），写入后永不修改。 */
  sentAt: Timestamp;
  /** activity：一条活动记录；marker：用户主动重置的时间起点，不产生活动。 */
  kind: 'activity' | 'marker';
}

// ---------- 实际活动 ----------

/**
 * 时间信息来源：
 *  - explicit：用户在消息里写明（含由写明的时长推出的时间）
 *  - inferred：系统默认推算（消息发送时间 / 上一条记录的结束时间）
 *  - manual：用户事后在时间线里手动修改
 *  - unknown：无法确定（仅用于开始时间）
 */
export type TimeSource = 'explicit' | 'inferred' | 'manual' | 'unknown';

export type CategoryId = 'basic' | 'extended';

export interface Activity {
  id: ID;
  name: string;
  /** null 表示开始时间未知。 */
  start: Timestamp | null;
  end: Timestamp;
  startSource: TimeSource;
  endSource: TimeSource;
  /** null 表示尚未分类。 */
  categoryId: CategoryId | null;
  note: string;
  /** 来源原始消息；手动补记的活动为空数组，合并后的活动可有多条。 */
  messageIds: ID[];
  /**
   * 所属项目，三种情况：
   *  - 没有这个字段：未指定，跟随它所对应计划的项目（没有计划或计划不属于项目时即不属于任何项目）；
   *  - null：用户明确指定「不属于任何项目」，即使对应的计划属于某个项目；
   *  - ID：用户指定的项目。
   * 旧版本的数据没有这个字段，等同于未指定。
   */
  projectId?: ID | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// ---------- 基础分类与分析标签 ----------

export interface Category {
  id: CategoryId;
  name: string;
  description: string;
}

export interface Tag {
  id: ID;
  name: string;
  /** 标签的定义、说明与适用条件。 */
  definition: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  /** 定义最近一次变更的时间，用于提示哪些判断早于当前定义。 */
  definitionUpdatedAt: Timestamp;
}

/** 已做出的判断。没有关系记录即「尚未判断」。 */
export type TagJudgment = 'yes' | 'no';
export type TagStatus = TagJudgment | 'unjudged';

export interface ActivityTagRelation {
  /** `${activityId}|${tagId}`，保证一条活动对一个标签只有一个判断。 */
  id: ID;
  activityId: ID;
  tagId: ID;
  status: TagJudgment;
  judgedAt: Timestamp;
}

// ---------- 计划 ----------

export interface PlanFields {
  name: string;
  /** 计划开始、结束时间。二者之差即「预留时长」。 */
  start: Timestamp;
  end: Timestamp;
  /** 预计耗时（分钟）：完成活动本身需要的时间，可不填。 */
  estimateMin: number | null;
  categoryId: CategoryId | null;
  tagIds: ID[];
  note: string;
}

export interface Plan extends PlanFields {
  id: ID;
  /**
   * 所属项目，可不属于任何项目。它不是计划内容的一部分：改它不产生历史版本，
   * 也不算「计划被调整过」。旧版本的数据没有这个字段，等同于 null。
   */
  projectId?: ID | null;
  /** 完成状态由用户标记；未完成时累计投入不视为最终耗时。 */
  done: boolean;
  doneAt: Timestamp | null;
  /** 软删除，保留历史版本供对照。 */
  deletedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface PlanVersion extends PlanFields {
  id: ID;
  planId: ID;
  /** 从 1 开始递增。 */
  seq: number;
  change: 'created' | 'edited' | 'deleted';
  deleted: boolean;
  savedAt: Timestamp;
}

export interface PlanActivityRelation {
  id: ID;
  planId: ID;
  activityId: ID;
  /** manual：人工关联；suggested：采纳了系统推荐。 */
  source: 'manual' | 'suggested';
  createdAt: Timestamp;
}

// ---------- 项目 ----------

export interface Project {
  id: ID;
  name: string;
  /** 截止时间（DDL）：最晚需要完成的时间点。 */
  deadline: Timestamp;
  /** 预计总耗时（分钟）：用户对完成项目所需时间的预测，可不填。不参与任何推断。 */
  estimateMin: number | null;
  /** 第一次填写的预计总耗时。之后再改预计也保留它，用来回看当初的判断。 */
  initialEstimateMin: number | null;
  note: string;
  /** 实际完成时间；null 表示进行中。项目状态由它决定。 */
  completedAt: Timestamp | null;
  /** 归档时间；null 表示未归档。归档只是把项目从日常视图里收起来，数据不变。 */
  archivedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/**
 * 日期级分配：某一天给某个项目留多少时间，不指定具体时段。
 * 具体时段就是带 projectId 的计划（Plan）；两者按天取较大值，不相加（见 projects.ts）。
 */
export interface Allocation {
  /** `${projectId}|${day}`，保证一个项目在一天只有一条。 */
  id: ID;
  projectId: ID;
  /** 本地日期，YYYY-MM-DD。 */
  day: string;
  minutes: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

// ---------- 分析 ----------

export interface ActivityFilter {
  /** 活动名称包含的文字，空串表示不限。 */
  text: string;
  /** 空数组表示不限；'none' 表示未分类。 */
  categories: Array<CategoryId | 'none'>;
  /** 空数组表示不限。 */
  tagIds: ID[];
  /** any：属于任一标签；all：同时属于全部标签。 */
  tagMode: 'any' | 'all';
}

export type RangePreset = 'today' | 'week' | 'month' | 'last30' | 'last90' | 'year' | 'custom';

export interface RangeSpec {
  preset: RangePreset;
  /** 仅 preset 为 custom 时使用，[from, to)。 */
  from?: Timestamp;
  to?: Timestamp;
}

export interface SavedAnalysis {
  id: ID;
  name: string;
  filter: ActivityFilter;
  range: RangeSpec;
  createdAt: Timestamp;
}

// ---------- 数据库 ----------

export interface Database {
  schemaVersion: 1;
  messages: Record<ID, RawMessage>;
  activities: Record<ID, Activity>;
  plans: Record<ID, Plan>;
  planVersions: Record<ID, PlanVersion>;
  planActivityRelations: Record<ID, PlanActivityRelation>;
  categories: Record<string, Category>;
  tags: Record<ID, Tag>;
  activityTagRelations: Record<ID, ActivityTagRelation>;
  savedAnalyses: Record<ID, SavedAnalysis>;
  projects: Record<ID, Project>;
  allocations: Record<ID, Allocation>;
}

export const COLLECTIONS = [
  'messages',
  'activities',
  'plans',
  'planVersions',
  'planActivityRelations',
  'categories',
  'tags',
  'activityTagRelations',
  'savedAnalyses',
  'projects',
  'allocations',
] as const;

export type CollectionName = (typeof COLLECTIONS)[number];

/** 半开区间 [from, to)。 */
export interface Range {
  from: Timestamp;
  to: Timestamp;
}
