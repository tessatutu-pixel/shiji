import { useAppState, useDb } from '../store/store';
import { useSyncStatus } from '../store/sync';
import { ActivitySheet, NewActivitySheet } from './ActivitySheet';
import { ActivityRow, Icons, Sheet } from './components';
import { useDevice } from './device';
import { InsightsPage } from './InsightsPage';
import { PlanPage } from './PlanPage';
import { NewPlanSheet, PlanSheet } from './PlanSheet';
import { ProjectDaySheet, ProjectFormSheet, ProjectLinkSheet } from './ProjectSheets';
import { ProjectsPage } from './ProjectsPage';
import { RecordPage } from './RecordPage';
import { TimelinePage } from './TimelinePage';
import { UiProvider, useUi, type Tab } from './ui-state';

const TABS: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
  { id: 'record', label: '记录', icon: Icons.record },
  { id: 'timeline', label: '时间线', icon: Icons.timeline },
  { id: 'project', label: '项目', icon: Icons.project },
  { id: 'plan', label: '计划', icon: Icons.plan },
  { id: 'insights', label: '洞察', icon: Icons.insights },
];

function ActivityListSheet({ title, ids, onClose }: { title: string; ids: string[]; onClose: () => void }) {
  const db = useDb();
  const ui = useUi();
  const activities = ids.map((id) => db.activities[id]).filter(Boolean);
  return (
    <Sheet title={title} onClose={onClose}>
      {activities.length ? (
        <div className="list">
          {activities.map((a) => (
            <ActivityRow key={a.id} db={db} activity={a} onClick={() => ui.openSheet({ kind: 'activity', id: a.id })} />
          ))}
        </div>
      ) : (
        <p className="small muted">没有活动。</p>
      )}
    </Sheet>
  );
}

function SheetHost() {
  const ui = useUi();
  const sheet = ui.sheet;
  const close = ui.closeSheet;
  if (!sheet) return null;
  switch (sheet.kind) {
    case 'activity':
      return <ActivitySheet key={sheet.id} id={sheet.id} onClose={close} />;
    case 'new-activity':
      return <NewActivitySheet start={sheet.start} end={sheet.end} onClose={close} />;
    case 'plan':
      return <PlanSheet key={sheet.id} id={sheet.id} focus={sheet.focus} day={sheet.day} basis={sheet.basis} onClose={close} />;
    case 'new-plan':
      return <NewPlanSheet start={sheet.start} end={sheet.end} projectId={sheet.projectId} name={sheet.name} onClose={close} />;
    case 'activity-list':
      return <ActivityListSheet title={sheet.title} ids={sheet.ids} onClose={close} />;
    case 'project-form':
      return <ProjectFormSheet key={sheet.id ?? 'new'} id={sheet.id} onClose={close} />;
    case 'project-day':
      return <ProjectDaySheet key={`${sheet.projectId}|${sheet.day}`} projectId={sheet.projectId} day={sheet.day} onClose={close} />;
    case 'project-link':
      return <ProjectLinkSheet key={sheet.projectId} projectId={sheet.projectId} onClose={close} />;
  }
}

function Shell() {
  const state = useAppState();
  const ui = useUi();
  const device = useDevice();
  const sync = useSyncStatus();
  // 网络不通之类会自动重试的问题不打扰；只有需要用户处理的才提示。
  const syncNeedsAttention = sync.error !== null && ['auth', 'not-found', 'public', 'format'].includes(sync.error.kind);

  if (state.status === 'loading') return <div className="app" />;
  if (state.status === 'error') {
    return (
      <div className="app">
        <div className="center-note" role="alert">
          <p style={{ color: 'var(--ink)', fontSize: 16 }}>无法打开本机的数据存储</p>
          <p className="small">{state.error}</p>
          <p className="small">请确认浏览器没有处于无痕模式，且允许本站保存数据，然后刷新页面。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <main className="page">
        {state.saveError && (
          <div className="banner" role="alert">
            最近的修改没能保存到本机：{state.saveError}
          </div>
        )}
        {syncNeedsAttention && (
          <div className="banner" role="alert">
            同步已暂停：{sync.error?.message}。请到「洞察 → 数据与备份」查看。
          </div>
        )}
        {device.updateReady && (
          <div className="banner row between" role="status">
            <span>新版本已经准备好。</span>
            <button type="button" className="btn sm" onClick={() => window.location.reload()}>
              刷新
            </button>
          </div>
        )}
        {ui.tab === 'record' && <RecordPage />}
        {ui.tab === 'timeline' && <TimelinePage />}
        {ui.tab === 'project' && <ProjectsPage />}
        {ui.tab === 'plan' && <PlanPage />}
        {ui.tab === 'insights' && <InsightsPage />}
      </main>
      <nav className="tabbar" aria-label="主导航">
        {TABS.map((t) => (
          <button key={t.id} type="button" className="tab" aria-current={ui.tab === t.id ? 'page' : undefined} onClick={() => ui.setTab(t.id)}>
            {t.icon}
            {t.label}
          </button>
        ))}
      </nav>
      <SheetHost />
      {ui.toastMessage && (
        <div className="toast" role="status">
          {ui.toastMessage}
          {ui.toastAction && (
            <button type="button" className="toast-action" onClick={ui.toastAction.run}>
              {ui.toastAction.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function App() {
  return (
    <UiProvider>
      <Shell />
    </UiProvider>
  );
}
