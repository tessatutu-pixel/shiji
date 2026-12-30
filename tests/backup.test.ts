import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { splitActivity, updateActivity } from '../src/domain/activities';
import { activitiesCSV, exportBackup, messagesCSV, parseBackup, plansCSV, projectsCSV, toCSV } from '../src/domain/backup';
import { linkActivity } from '../src/domain/compare';
import { emptyDatabase } from '../src/domain/db';
import { createPlan, updatePlan } from '../src/domain/plans';
import { createProject, setActivitiesProject, setAllocation } from '../src/domain/projects';
import { resetAnchor } from '../src/domain/record';
import { saveAnalysis } from '../src/domain/saved';
import { createTag, setTagStatus } from '../src/domain/tags';
import type { Database } from '../src/domain/types';
import { openStorage } from '../src/store/storage';
import { at, log } from './helpers';

const NOW = at(6, 20);

/** 覆盖原有九类数据对象的一份数据（项目相关的见 withProject）。 */
function full(): Database {
  let db = log([
    [at(6, 9), '到公司了'],
    [at(6, 11), '写报告，"初稿"'],
    [at(6, 12), '吃饭'],
  ]);
  db = resetAnchor(db, at(6, 13), 'marker');
  db = updateActivity(db, 'a3', { categoryId: 'basic', note: '食堂\n二楼' }, NOW);
  db = createTag(db, { name: '工作', definition: '上班时间内的任务' }, NOW, 't1');
  db = setTagStatus(db, ['a2'], 't1', 'yes', NOW);
  db = setTagStatus(db, ['a3'], 't1', 'no', NOW);
  db = createPlan(db, { name: '写报告', start: at(6, 9), end: at(6, 11), estimateMin: 90, tagIds: ['t1'] }, at(5, 21), { planId: 'p1', versionId: 'v1' });
  db = updatePlan(db, 'p1', { start: at(6, 9, 30), end: at(6, 11, 30) }, at(6, 8), 'v2');
  db = linkActivity(db, 'a2', 'p1', NOW);
  db = saveAnalysis(db, { name: '工作时间', filter: { text: '', categories: [], tagIds: ['t1'], tagMode: 'any' }, range: { preset: 'month' } }, NOW, 's1');
  return db;
}

/** 在 full() 之上加一个项目：一条日期级分配、一项属于它的计划、一段事后关联的活动。 */
function withProject(): Database {
  let db = createProject(full(), { name: '季度报告', deadline: at(9, 18), estimateMin: 480, note: '给老板' }, NOW, 'pj1');
  db = setAllocation(db, 'pj1', at(7, 0), 180, NOW);
  db = updatePlan(db, 'p1', { projectId: 'pj1' }, NOW, 'v3');
  db = setActivitiesProject(db, ['a3'], 'pj1', NOW);
  return db;
}

describe('JSON 备份与恢复', () => {
  it('完整往返：恢复后的数据与导出前完全一致', () => {
    const db = full();
    expect(parseBackup(exportBackup(db, NOW))).toEqual(db);
  });

  it('项目、日期级分配和项目归属随备份完整往返', () => {
    const db = withProject();
    const restored = parseBackup(exportBackup(db, NOW));
    expect(restored).toEqual(db);
    expect(restored.projects.pj1).toMatchObject({ name: '季度报告', deadline: at(9, 18), estimateMin: 480 });
    expect(Object.values(restored.allocations)).toEqual([expect.objectContaining({ projectId: 'pj1', day: '2026-01-07', minutes: 180 })]);
    expect(restored.plans.p1.projectId).toBe('pj1');
    expect(restored.activities.a3.projectId).toBe('pj1');
  });

  it('加入项目之前导出的旧备份照常可以导入', () => {
    const file = JSON.parse(exportBackup(full(), NOW));
    delete file.data.projects;
    delete file.data.allocations;
    const db = parseBackup(JSON.stringify(file));
    expect(db).toEqual(full());
    expect(db.projects).toEqual({});
    expect(db.allocations).toEqual({});
  });

  it('丢弃指向不存在项目的日期级分配，并拒绝格式不对的分配', () => {
    const file = JSON.parse(exportBackup(withProject(), NOW));
    delete file.data.projects.pj1;
    expect(parseBackup(JSON.stringify(file)).allocations).toEqual({});

    const broken = JSON.parse(exportBackup(withProject(), NOW));
    Object.values<{ day: string }>(broken.data.allocations)[0].day = '明天';
    expect(() => parseBackup(JSON.stringify(broken))).toThrow('「项目时间分配」中有记录的「day」字段不正确');
  });

  it('备份文件带有应用标识、版本和导出时间', () => {
    const file = JSON.parse(exportBackup(full(), NOW));
    expect(file).toMatchObject({ app: 'shiji', schemaVersion: 1, exportedAt: new Date(NOW).toISOString() });
    expect(Object.keys(file.data.messages)).toHaveLength(4);
  });

  it('拒绝不是本应用的文件，并说明原因', () => {
    expect(() => parseBackup('not json')).toThrow('不是有效的 JSON 文件');
    expect(() => parseBackup('{"hello":1}')).toThrow('不是时迹的备份文件');
    expect(() => parseBackup(JSON.stringify({ app: 'shiji', schemaVersion: 99, data: {} }))).toThrow('不支持的备份版本');
    expect(() => parseBackup(JSON.stringify({ app: 'shiji', schemaVersion: 1 }))).toThrow('缺少数据部分');
  });

  it('拒绝结构损坏的记录，而不是导入残缺数据', () => {
    const file = JSON.parse(exportBackup(full(), NOW));
    file.data.activities.a2.end = '不是数字';
    expect(() => parseBackup(JSON.stringify(file))).toThrow('「活动」中有记录的「end」字段不正确');

    const file2 = JSON.parse(exportBackup(full(), NOW));
    file2.data.messages.m1.id = 'other';
    expect(() => parseBackup(JSON.stringify(file2))).toThrow('缺少正确的 id');
  });

  it('丢弃指向不存在记录的关系', () => {
    const file = JSON.parse(exportBackup(full(), NOW));
    delete file.data.activities.a2;
    const db = parseBackup(JSON.stringify(file));
    expect(Object.values(db.activityTagRelations).map((r) => r.activityId)).toEqual(['a3']);
    expect(db.planActivityRelations).toEqual({});
  });

  it('缺少的集合按空处理，基础分类始终存在', () => {
    const db = parseBackup(JSON.stringify({ app: 'shiji', schemaVersion: 1, data: { messages: {} } }));
    expect(Object.keys(db.categories)).toEqual(['basic', 'extended']);
    expect(db.activities).toEqual({});
  });
});

describe('CSV 导出', () => {
  it('转义逗号、引号和换行，并带 BOM', () => {
    const csv = toCSV(['a', 'b'], [['x,y', 'he said "hi"'], ['line1\nline2', null]]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"x,y","he said ""hi"""');
    expect(csv).toContain('"line1\nline2",');
  });

  it('活动表包含时间、时长、分类、标签、来源、原始消息和关联计划', () => {
    const lines = activitiesCSV(full()).replace('\uFEFF', '').split('\r\n');
    expect(lines[0]).toBe('ID,活动名称,开始时间,结束时间,时长(分钟),基础分类,标签,开始时间来源,结束时间来源,备注,原始消息,关联计划,项目');
    expect(lines[1]).toBe('a1,到公司了,,2026-01-06 09:00,,未分类,,未知,系统推算,,到公司了,,');
    expect(lines[2]).toBe('a2,"写报告，""初稿""",2026-01-06 09:00,2026-01-06 11:00,120,未分类,工作,系统推算,系统推算,,"写报告，""初稿""",写报告,');
    expect(lines[3]).toContain('基础性时间');
  });

  it('拆分后的两段活动各占一行，指向同一条原始消息', () => {
    const db = splitActivity(full(), 'a2', at(6, 10), NOW, 'a2b');
    const rows = activitiesCSV(db).split('\r\n').filter((l) => l.includes('初稿'));
    expect(rows).toHaveLength(2);
  });

  it('原始消息表和计划表', () => {
    const messages = messagesCSV(full()).split('\r\n');
    expect(messages).toHaveLength(6); // 表头 + 4 条 + 结尾空行
    expect(messages[4]).toContain('重置起点');

    const plans = plansCSV(full()).replace('\uFEFF', '').split('\r\n');
    expect(plans[1]).toBe('p1,写报告,2026-01-06 09:30,2026-01-06 11:30,120,90,,工作,,否,否,2026-01-06 09:00,2026-01-06 11:00,1,');
  });

  it('项目表分别列出预计、已分配和实际投入；活动表与计划表带上所属项目', () => {
    const db = withProject();
    const projects = projectsCSV(db, NOW).replace('\uFEFF', '').split('\r\n');
    expect(projects[0]).toBe(
      'ID,项目名称,截止时间,状态,实际完成时间,预计总耗时(分钟),最初预计(分钟),累计计划分配(分钟),其中已定时段(分钟),未来已分配(分钟),实际累计投入(分钟),实际活动条数,备注',
    );
    // 计划 p1 在 1 月 6 日 9:30–11:30（2 小时，此刻已过），1 月 7 日另按天分配了 3 小时；
    // 活动 a2（9–11 点，跟随计划 p1）与 a3（11–12 点，事后关联）共 3 小时。
    expect(projects[1]).toBe('pj1,季度报告,2026-01-09 18:00,进行中,,480,480,300,120,180,180,2,给老板');

    expect(activitiesCSV(db).split('\r\n')[3].endsWith(',季度报告')).toBe(true);
    expect(plansCSV(db).split('\r\n')[1].endsWith(',季度报告')).toBe(true);
  });
});

describe('本地持久化（IndexedDB）', () => {
  it('关闭后重新打开，数据原样恢复', async () => {
    const factory = new IDBFactory();
    const db = full();
    const first = await openStorage('test', factory);
    await first.persist(emptyDatabase(), db);
    first.close();

    const second = await openStorage('test', factory);
    expect((await second.load()).db).toEqual(db);
    second.close();
  });

  it('只写入发生变化的记录，删除的记录从磁盘移除', async () => {
    const factory = new IDBFactory();
    const storage = await openStorage('test', factory);
    const v1 = full();
    await storage.persist(emptyDatabase(), v1);

    let v2 = updateActivity(v1, 'a2', { name: '写报告初稿' }, NOW);
    v2 = setTagStatus(v2, ['a3'], 't1', 'unjudged', NOW);
    await storage.persist(v1, v2);

    const { db: loaded } = await storage.load();
    expect(loaded).toEqual(v2);
    expect(loaded.activities.a2.name).toBe('写报告初稿');
    expect(Object.keys(loaded.activityTagRelations)).toHaveLength(1);
    storage.close();
  });

  it('旧版本的数据库（还没有项目相关的表）升级后原有数据都在，并且可以保存项目', async () => {
    const factory = new IDBFactory();
    // 第 2 版的结构：九张数据表加同步信息，没有 projects 和 allocations。
    const OLD_STORES = ['messages', 'activities', 'plans', 'planVersions', 'planActivityRelations', 'categories', 'tags', 'activityTagRelations', 'savedAnalyses'] as const;
    const old = full();
    await new Promise<void>((resolve, reject) => {
      const open = factory.open('legacy', 2);
      open.onupgradeneeded = () => {
        for (const store of OLD_STORES) open.result.createObjectStore(store, { keyPath: 'id' });
        open.result.createObjectStore('syncMeta', { keyPath: 'key' });
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const idb = open.result;
        const tx = idb.transaction([...OLD_STORES, 'syncMeta'], 'readwrite');
        for (const store of OLD_STORES) for (const record of Object.values(old[store])) tx.objectStore(store).put(record);
        tx.objectStore('syncMeta').put({ key: 'activities/gone', t: 123, d: true });
        tx.onerror = () => reject(tx.error);
        tx.oncomplete = () => {
          idb.close();
          resolve();
        };
      };
    });

    const storage = await openStorage('legacy', factory);
    const loaded = await storage.load();
    expect(loaded.db).toEqual(old);
    expect(loaded.meta).toEqual({ 'activities/gone': { t: 123, d: true } });

    // 升级后的库可以正常保存项目数据
    let next = createProject(loaded.db, { name: '季度报告', deadline: at(9, 18) }, NOW, 'pj1');
    next = setAllocation(next, 'pj1', at(7, 0), 180, NOW);
    next = setActivitiesProject(next, ['a2'], 'pj1', NOW);
    await storage.persist(loaded.db, next);
    storage.close();

    const reopened = await openStorage('legacy', factory);
    expect((await reopened.load()).db).toEqual(next);
    reopened.close();
  });

  it('空库打开时带有两个基础分类', async () => {
    const storage = await openStorage('fresh', new IDBFactory());
    const { db, meta } = await storage.load();
    expect(db).toEqual(emptyDatabase());
    expect(meta).toEqual({});
    storage.close();
  });

  it('恢复备份会整体替换原有数据', async () => {
    const factory = new IDBFactory();
    const storage = await openStorage('test', factory);
    await storage.persist(emptyDatabase(), full());
    const other = log([[at(7, 9), '另一份数据']]);
    await storage.replace(other);
    expect((await storage.load()).db).toEqual(other);
    storage.close();
  });
});
