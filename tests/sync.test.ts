import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { deleteActivity, updateActivity } from '../src/domain/activities';
import { exportBackup, parseBackupFile } from '../src/domain/backup';
import { linkActivity, planIdOfActivity } from '../src/domain/compare';
import { emptyDatabase } from '../src/domain/db';
import { createPlan } from '../src/domain/plans';
import { createProject, deleteProject, projectDay, projectIdOfActivity, projectIdOfPlan, setActivitiesProject, setAllocation, updateProject } from '../src/domain/projects';
import { sendMessage } from '../src/domain/record';
import { mergeStates, stampChanges, type SyncState } from '../src/domain/sync';
import { createTag, deleteTag, setTagStatus, tagStatusOf } from '../src/domain/tags';
import { COLLECTIONS, type Database } from '../src/domain/types';
import { SyncError, type RemoteFile } from '../src/store/github';
import { openStorage } from '../src/store/storage';
import { syncOnce } from '../src/store/sync';
import { at, log, names } from './helpers';

const T0 = at(6, 20);
const later = (minutes: number) => T0 + minutes * 60_000;

/** 一台设备：数据加同步信息，修改时的记账方式与 store.update 相同。 */
class Device {
  state: SyncState = { db: emptyDatabase(), meta: {} };

  edit(fn: (db: Database) => Database, now: number): this {
    const next = fn(this.state.db);
    this.state = { db: next, meta: stampChanges(this.state.db, next, this.state.meta, now) };
    return this;
  }

  get db() {
    return this.state.db;
  }
}

/** 仓库里的那个文件：写入时版本号对不上就拒绝，和 GitHub 一样。 */
class Remote {
  file: RemoteFile | null = null;
  writes = 0;
  /** 在下一次读取完成之后、写入之前插入一段操作，用来模拟另一台设备抢先写入。 */
  afterNextRead: (() => Promise<unknown>) | null = null;

  read = async () => {
    const file = this.file;
    const hook = this.afterNextRead;
    this.afterNextRead = null;
    if (hook) await hook();
    return file;
  };

  write = async (text: string, sha: string | null) => {
    if ((this.file?.sha ?? null) !== sha) throw new SyncError('conflict', '已被更新');
    this.writes++;
    this.file = { text, sha: `v${this.writes}` };
    return { sha: this.file.sha };
  };
}

const sync = (device: Device, remote: Remote, now = T0) =>
  syncOnce({
    read: remote.read,
    write: remote.write,
    snapshot: () => device.state,
    apply: (state) => {
      device.state = state;
    },
    now: () => now,
  });

describe('本机修改时记录同步信息', () => {
  it('新建和普通修改靠记录自带的时间，不需要额外信息', () => {
    const device = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9));
    device.edit((db) => updateActivity(db, 'a1', { name: '通勤' }, T0), T0);
    expect(device.state.meta).toEqual({});
  });

  it('删除留下删除标记，连带删除的关系也各有一个', () => {
    const device = new Device()
      .edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9))
      .edit((db) => createTag(db, { name: '通勤' }, T0, 't1'), T0)
      .edit((db) => setTagStatus(db, ['a1'], 't1', 'yes', T0), T0)
      .edit((db) => deleteActivity(db, 'a1'), later(5));
    expect(device.state.meta).toEqual({
      'activities/a1': { t: later(5), d: true },
      'activityTagRelations/a1|t1': { t: later(5), d: true },
    });
    // 原始消息不受影响
    expect(Object.keys(device.db.messages)).toEqual(['m1']);
  });

  it('修改没有推进记录自带的时间时，补记一个时间戳', () => {
    const device = new Device()
      .edit((db) => createTag(db, { name: '工作' }, T0, 't1'), T0)
      .edit((db) => createPlan(db, { name: '写报告', start: at(7, 9), end: at(7, 11), tagIds: ['t1'] }, T0, { planId: 'p1', versionId: 'v1' }), T0)
      // 删除标签会把它从计划里拿掉，但不改计划的 updatedAt
      .edit((db) => deleteTag(db, 't1'), later(3));
    expect(device.db.plans.p1.tagIds).toEqual([]);
    expect(device.state.meta['plans/p1']).toEqual({ t: later(3) });
    expect(device.state.meta['tags/t1']).toEqual({ t: later(3), d: true });
  });

  it('撤销判断后重新判断：删除标记被新的记录取代', () => {
    const device = new Device()
      .edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9))
      .edit((db) => createTag(db, { name: '通勤' }, T0, 't1'), T0)
      .edit((db) => setTagStatus(db, ['a1'], 't1', 'yes', later(1)), later(1))
      .edit((db) => setTagStatus(db, ['a1'], 't1', 'unjudged', later(2)), later(2));
    expect(device.state.meta['activityTagRelations/a1|t1']).toEqual({ t: later(2), d: true });
    device.edit((db) => setTagStatus(db, ['a1'], 't1', 'no', later(3)), later(3));
    expect(device.state.meta).toEqual({});
  });

  it('时钟回拨时，新的修改仍然排在旧的之后', () => {
    const device = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9)).edit((db) => deleteActivity(db, 'a1'), at(6, 8));
    expect(device.state.meta['activities/a1'].t).toBeGreaterThan(at(6, 9));
  });
});

describe('合并两份数据', () => {
  const base = () => new Device().edit((db) => log([[at(6, 9), '到公司了'], [at(6, 11), '写报告']], db), at(6, 11));
  const clone = (d: Device) => Object.assign(new Device(), { state: d.state });

  it('各自新增的记录都保留；与参数顺序无关', () => {
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9));
    const laptop = new Device().edit((db) => sendLater(db), at(6, 12));
    const ab = mergeStates(phone.state, laptop.state);
    const ba = mergeStates(laptop.state, phone.state);
    expect(names(ab.state.db)).toEqual(['到公司了', '吃饭']);
    expect(ab.state).toEqual(ba.state);
    expect(ab.changedLocal && ab.changedRemote).toBe(true);
  });

  it('同一条记录两边都改了：以较新的修改为准', () => {
    const phone = base();
    const laptop = clone(phone);
    phone.edit((db) => updateActivity(db, 'a2', { name: '写周报' }, later(1)), later(1));
    laptop.edit((db) => updateActivity(db, 'a2', { note: '第三节没写完' }, later(2)), later(2));
    const merged = mergeStates(phone.state, laptop.state);
    expect(merged.state.db.activities.a2).toEqual(laptop.db.activities.a2);
    expect(mergeStates(laptop.state, phone.state).state).toEqual(merged.state);
    expect(merged.changedRemote).toBe(false);
  });

  it('删除会传播：一边删除后，另一边没再改过的记录不会回来', () => {
    const phone = base();
    const laptop = clone(phone);
    phone.edit((db) => deleteActivity(db, 'a2'), later(5));
    const merged = mergeStates(laptop.state, phone.state);
    expect(names(merged.state.db)).toEqual(['到公司了']);
    expect(merged.state.meta['activities/a2']).toEqual({ t: later(5), d: true });
    // 原始消息仍然保留
    expect(Object.keys(merged.state.db.messages)).toHaveLength(2);
  });

  it('一边删除、另一边在那之后又修改：保留修改', () => {
    const phone = base();
    const laptop = clone(phone);
    phone.edit((db) => deleteActivity(db, 'a2'), later(5));
    laptop.edit((db) => updateActivity(db, 'a2', { name: '写周报' }, later(9)), later(9));
    const merged = mergeStates(phone.state, laptop.state);
    expect(merged.state.db.activities.a2.name).toBe('写周报');
    expect(merged.state.meta['activities/a2']).toBeUndefined();
    expect(mergeStates(laptop.state, phone.state).state).toEqual(merged.state);
  });

  it('一边删了活动，另一边同时给它打了标签：标签判断随活动一起清理', () => {
    const phone = base().edit((db) => createTag(db, { name: '工作' }, T0, 't1'), T0);
    const laptop = clone(phone);
    laptop.edit((db) => setTagStatus(db, ['a2'], 't1', 'yes', later(1)), later(1));
    phone.edit((db) => deleteActivity(db, 'a2'), later(2));
    const merged = mergeStates(phone.state, laptop.state);
    expect(merged.state.db.activityTagRelations).toEqual({});
    expect(merged.state.meta['activityTagRelations/a2|t1']).toEqual({ t: later(2), d: true });
    expect(mergeStates(laptop.state, phone.state).state).toEqual(merged.state);
  });

  it('两边把同一条活动关联到不同计划：保留较新的那一条', () => {
    const phone = base()
      .edit((db) => createPlan(db, { name: '写报告', start: at(6, 9), end: at(6, 11) }, T0, { planId: 'p1', versionId: 'v1' }), T0)
      .edit((db) => createPlan(db, { name: '写周报', start: at(6, 9), end: at(6, 11) }, T0, { planId: 'p2', versionId: 'v2' }), T0);
    const laptop = clone(phone);
    phone.edit((db) => linkActivity(db, 'a2', 'p1', later(1)), later(1));
    laptop.edit((db) => linkActivity(db, 'a2', 'p2', later(2)), later(2));
    const merged = mergeStates(phone.state, laptop.state);
    expect(planIdOfActivity(merged.state.db, 'a2')).toBe('p2');
    expect(Object.keys(merged.state.db.planActivityRelations)).toHaveLength(1);
    expect(mergeStates(laptop.state, phone.state).state).toEqual(merged.state);
  });

  it('项目与日期级分配：各自新增的都保留；同一项目同一天两边都分配过，以较新的为准', () => {
    const phone = base().edit((db) => createProject(db, { name: '论文实验', deadline: at(11, 22) }, T0, 'pj1'), T0);
    const laptop = clone(phone);
    phone.edit((db) => setAllocation(db, 'pj1', at(7, 0), 120, later(1)), later(1));
    phone.edit((db) => setAllocation(db, 'pj1', at(8, 0), 60, later(1)), later(1));
    laptop.edit((db) => setAllocation(db, 'pj1', at(7, 0), 180, later(2)), later(2));
    laptop.edit((db) => createProject(db, { name: '周报', deadline: at(9, 16) }, later(2), 'pj2'), later(2));
    laptop.edit((db) => setActivitiesProject(db, ['a2'], 'pj1', later(3)), later(3));

    const merged = mergeStates(phone.state, laptop.state);
    expect(Object.keys(merged.state.db.projects).sort()).toEqual(['pj1', 'pj2']);
    // 同一天只有一条分配，不会变成 2 + 3 = 5 小时
    expect(Object.values(merged.state.db.allocations)).toHaveLength(2);
    expect(projectDay(merged.state.db, 'pj1', at(7, 0)).allocMs).toBe(180 * 60_000);
    expect(projectDay(merged.state.db, 'pj1', at(8, 0)).allocMs).toBe(60 * 60_000);
    expect(projectIdOfActivity(merged.state.db, 'a2')).toBe('pj1');
    expect(mergeStates(laptop.state, phone.state).state).toEqual(merged.state);
  });

  it('取消某一天的分配会传播到另一台设备', () => {
    const phone = base()
      .edit((db) => createProject(db, { name: '论文实验', deadline: at(11, 22) }, T0, 'pj1'), T0)
      .edit((db) => setAllocation(db, 'pj1', at(7, 0), 120, T0), T0);
    const laptop = clone(phone);
    phone.edit((db) => setAllocation(db, 'pj1', at(7, 0), 0, later(5)), later(5));
    const merged = mergeStates(laptop.state, phone.state);
    expect(merged.state.db.allocations).toEqual({});
    expect(merged.changedLocal).toBe(true);
  });

  it('一边删了项目，另一边同时给它分配时间、安排计划：分配随项目清理，计划保留但不再属于项目', () => {
    const phone = base().edit((db) => createProject(db, { name: '论文实验', deadline: at(11, 22) }, T0, 'pj1'), T0);
    const laptop = clone(phone);
    laptop.edit((db) => setAllocation(db, 'pj1', at(7, 0), 120, later(1)), later(1));
    laptop.edit((db) => createPlan(db, { name: '跑实验', start: at(7, 9), end: at(7, 11), projectId: 'pj1' }, later(1), { planId: 'p1', versionId: 'v1' }), later(1));
    phone.edit((db) => deleteProject(db, 'pj1', later(2)), later(2));

    const merged = mergeStates(phone.state, laptop.state);
    expect(merged.state.db.projects).toEqual({});
    expect(merged.state.db.allocations).toEqual({});
    expect(merged.state.meta['allocations/pj1|2026-01-07']).toEqual({ t: later(2), d: true });
    expect(merged.state.db.plans.p1.name).toBe('跑实验');
    expect(projectIdOfPlan(merged.state.db, merged.state.db.plans.p1)).toBeNull();
    expect(mergeStates(laptop.state, phone.state).state).toEqual(merged.state);
  });

  it('一边删了项目，另一边在那之后又改了它：保留修改', () => {
    const phone = base().edit((db) => createProject(db, { name: '论文实验', deadline: at(11, 22) }, T0, 'pj1'), T0);
    const laptop = clone(phone);
    phone.edit((db) => deleteProject(db, 'pj1', later(2)), later(2));
    laptop.edit((db) => updateProject(db, 'pj1', { deadline: at(12, 22) }, later(5)), later(5));
    const merged = mergeStates(phone.state, laptop.state);
    expect(merged.state.db.projects.pj1.deadline).toBe(at(12, 22));
  });

  it('两份相同的数据合并后没有变化，并且直接沿用原来的对象', () => {
    const phone = base();
    const copy: SyncState = JSON.parse(JSON.stringify(phone.state));
    const merged = mergeStates(phone.state, copy);
    expect(merged.changedLocal).toBe(false);
    expect(merged.changedRemote).toBe(false);
    expect(merged.state.db).toBe(phone.state.db);
    expect(merged.state.meta).toBe(phone.state.meta);
  });

  it('只有变化的表换成新对象，其余沿用本机原对象', () => {
    const phone = base();
    const laptop = clone(phone).edit((db) => createTag(db, { name: '工作' }, later(1), 't1'), later(1));
    const merged = mergeStates(phone.state, laptop.state);
    expect(merged.state.db.activities).toBe(phone.db.activities);
    expect(merged.state.db.messages).toBe(phone.db.messages);
    expect(merged.state.db.tags).not.toBe(phone.db.tags);
    expect(merged.changedLocal).toBe(true);
    expect(merged.changedRemote).toBe(false);
  });

  it('两个内置的基础分类不参与合并', () => {
    const phone = base();
    const merged = mergeStates(phone.state, { db: emptyDatabase(), meta: {} });
    expect(merged.state.db.categories).toBe(phone.db.categories);
  });
});

/** 在另一台设备上记一条。真实的 id 是随机的，两台设备不会撞上；这里手动给一个不同的。 */
function sendLater(db: Database): Database {
  return sendMessage(db, '吃饭', at(6, 12), { messageId: 'mx', activityId: 'ax' });
}

describe('两台设备通过同一个文件同步', () => {
  it('轮流同步后两边数据一致，没有新变化时不再写入', async () => {
    const remote = new Remote();
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了'], [at(6, 11), '写报告']], db), at(6, 11));
    const laptop = new Device();

    expect(await sync(phone, remote)).toEqual({ pulled: false, pushed: true });
    expect(await sync(laptop, remote)).toEqual({ pulled: true, pushed: false });
    expect(laptop.db).toEqual(phone.db);

    laptop.edit((db) => updateActivity(db, 'a1', { name: '通勤', categoryId: 'basic' }, later(1)), later(1));
    phone.edit((db) => deleteActivity(db, 'a2'), later(2));
    phone.edit((db) => log([[later(3), '开会']], db), later(3));

    await sync(laptop, remote);
    expect(await sync(phone, remote)).toEqual({ pulled: true, pushed: true });
    expect(await sync(laptop, remote)).toEqual({ pulled: true, pushed: false });

    expect(laptop.state).toEqual(phone.state);
    expect(names(phone.db)).toEqual(['通勤', '开会']);
    expect(phone.db.activities.a1.categoryId).toBe('basic');

    const writes = remote.writes;
    await sync(phone, remote);
    await sync(laptop, remote);
    expect(remote.writes).toBe(writes);
  });

  it('写入时发现另一台设备抢先写过：重新读取、合并后再写', async () => {
    const remote = new Remote();
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9));
    await sync(phone, remote);
    const laptop = new Device();
    await sync(laptop, remote);

    phone.edit((db) => log([[later(1), '写报告']], db), later(1));
    laptop.edit((db) => createTag(db, { name: '工作' }, later(2), 't1'), later(2));

    // 手机读完文件、还没写回的时候，电脑完成了一次同步
    remote.afterNextRead = () => sync(laptop, remote);
    expect(await sync(phone, remote)).toEqual({ pulled: true, pushed: true });
    await sync(laptop, remote);

    expect(laptop.state).toEqual(phone.state);
    expect(names(phone.db)).toEqual(['到公司了', '写报告']);
    expect(Object.keys(phone.db.tags)).toEqual(['t1']);
  });

  it('仓库里的文件不是时迹的数据时不覆盖它', async () => {
    const remote = new Remote();
    remote.file = { text: '{"hello":1}', sha: 'x' };
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9));
    await expect(sync(phone, remote)).rejects.toMatchObject({ kind: 'format' });
    expect(remote.writes).toBe(0);
    expect(remote.file.text).toBe('{"hello":1}');
  });

  it('仓库和本机都没有变化时，什么都不做', async () => {
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9));
    const before = phone.state;
    const result = await syncOnce({
      read: async () => 'unchanged',
      write: async () => {
        throw new Error('不应写入');
      },
      snapshot: () => phone.state,
      apply: () => {
        throw new Error('不应改动本机');
      },
      now: () => T0,
    });
    expect(result).toEqual({ pulled: false, pushed: false });
    expect(phone.state).toBe(before);
  });

  it('空文件当作还没有数据', async () => {
    const remote = new Remote();
    remote.file = { text: '\n', sha: null as unknown as string };
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9));
    expect(await sync(phone, remote)).toEqual({ pulled: false, pushed: true });
  });

  it('恢复备份以备份为准：其他设备上多出来的记录也被删除', async () => {
    const remote = new Remote();
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9));
    const backup = phone.db;
    phone.edit((db) => log([[at(6, 11), '写报告']], db), at(6, 11));
    await sync(phone, remote);
    const laptop = new Device();
    await sync(laptop, remote);
    expect(names(laptop.db)).toEqual(['到公司了', '写报告']);

    // 在手机上用旧备份替换当前数据（与 store.replaceAll 的记账方式相同）
    phone.state = { db: backup, meta: stampChanges(phone.db, backup, phone.state.meta, later(30), { force: true }) };
    await sync(phone, remote);
    await sync(laptop, remote);
    expect(names(laptop.db)).toEqual(['到公司了']);
    expect(laptop.state).toEqual(phone.state);
  });
});

describe('备份文件里的同步信息', () => {
  it('带同步信息导出后可以原样读回', () => {
    const device = new Device().edit((db) => log([[at(6, 9), '到公司了'], [at(6, 11), '写报告']], db), at(6, 11)).edit((db) => deleteActivity(db, 'a2'), later(1));
    for (const compact of [false, true]) {
      const state = parseBackupFile(exportBackup(device.db, T0, device.state.meta, { compact }));
      expect(state).toEqual(device.state);
    }
  });

  it('旧版本导出的备份没有同步信息，照常读取', () => {
    const db = log([[at(6, 9), '到公司了']]);
    expect(parseBackupFile(exportBackup(db, T0))).toEqual({ db, meta: {} });
  });

  it('格式不对的同步信息条目被忽略', () => {
    const file = JSON.parse(exportBackup(emptyDatabase(), T0));
    file.sync = { 'activities/a1': { t: 5, d: true }, 'activities/a2': { t: 'x' }, 'nope/a3': { t: 5 }, plain: 1, 'tags/t1': { t: 7, d: 'yes' } };
    expect(parseBackupFile(JSON.stringify(file)).meta).toEqual({ 'activities/a1': { t: 5, d: true }, 'tags/t1': { t: 7 } });
  });

  it('合并导入旧备份：两边的记录合在一起', () => {
    const old = parseBackupFile(exportBackup(log([[at(5, 9), '到公司了']]), T0));
    const device = new Device().edit((db) => sendLater(db), at(6, 12));
    const merged = mergeStates(device.state, old);
    expect(names(merged.state.db)).toEqual(['到公司了', '吃饭']);
  });
});

describe('同步信息的本地持久化', () => {
  it('删除标记随数据一起保存，重新打开后还在', async () => {
    const factory = new IDBFactory();
    const device = new Device().edit((db) => log([[at(6, 9), '到公司了'], [at(6, 11), '写报告']], db), at(6, 11));
    const before = device.state;
    device.edit((db) => deleteActivity(db, 'a2'), later(1));

    const first = await openStorage('test', factory);
    await first.persist(emptyDatabase(), before.db, {}, before.meta);
    await first.persist(before.db, device.db, before.meta, device.state.meta);
    first.close();

    const second = await openStorage('test', factory);
    expect(await second.load()).toEqual(device.state);

    // 判断重新建立后，对应的标记从磁盘上移除
    const cleared = { ...device.state.meta };
    delete cleared['activities/a2'];
    await second.persist(device.db, device.db, device.state.meta, cleared);
    expect((await second.load()).meta).toEqual(cleared);
    second.close();
  });

  it('从没有同步信息的旧版数据库升级：原有数据原样保留', async () => {
    const factory = new IDBFactory();
    const db = log([[at(6, 9), '到公司了']]);
    // 第 1 版的结构：只有九个数据表
    await new Promise<void>((resolve, reject) => {
      const open = factory.open('legacy', 1);
      open.onupgradeneeded = () => {
        for (const store of COLLECTIONS) open.result.createObjectStore(store, { keyPath: 'id' });
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const idb = open.result;
        const tx = idb.transaction(['messages', 'activities'], 'readwrite');
        tx.objectStore('messages').put(db.messages.m1);
        tx.objectStore('activities').put(db.activities.a1);
        tx.oncomplete = () => {
          idb.close();
          resolve();
        };
      };
    });

    const storage = await openStorage('legacy', factory);
    expect(await storage.load()).toEqual({ db, meta: {} });
    await storage.replace(db, { 'activities/gone': { t: T0, d: true } });
    expect((await storage.load()).meta).toEqual({ 'activities/gone': { t: T0, d: true } });
    storage.close();
  });
});

describe('tagStatusOf 在合并后的数据上', () => {
  it('较新的判断覆盖较旧的判断', () => {
    const phone = new Device().edit((db) => log([[at(6, 9), '到公司了']], db), at(6, 9)).edit((db) => createTag(db, { name: '通勤' }, T0, 't1'), T0);
    const laptop = Object.assign(new Device(), { state: phone.state });
    phone.edit((db) => setTagStatus(db, ['a1'], 't1', 'yes', later(1)), later(1));
    laptop.edit((db) => setTagStatus(db, ['a1'], 't1', 'no', later(2)), later(2));
    expect(tagStatusOf(mergeStates(phone.state, laptop.state).state.db, 'a1', 't1')).toBe('no');
  });
});
