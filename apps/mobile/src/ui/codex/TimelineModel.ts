import type {
  SessionTimelineValue, TimelineAnnotation, TimelinePriority, TimelineTarget, TimelineTask, TimelineTree,
} from "@dsh-mobile/protocol";

export const statusLabels = {
  active: "进行中", blocked: "已阻塞", paused: "已暂停", pending: "待开始", done: "已完成", retired: "已移除",
};
type Status = TimelineTask["status"];
const states = ["active", "blocked", "paused", "pending", "done"] as const;
type Measure = { progress: number; status: Status };
export interface TaskRow extends Measure {
  task: TimelineTask;
  depth: number;
  priority: TimelinePriority;
  group: boolean;
}

// Only leaves own progress. Siblings divide their parent's share, including at the virtual root.
function measure(rows: TaskRow[]): Measure {
  const largest = rows.reduce((value, row) => Math.max(value, row.task.timeShare), 0);
  if (!largest) return { progress: 0, status: "pending" };
  let sum = 0, weights = 0;
  for (const row of rows) {
    const weight = row.task.timeShare / largest;
    sum += row.progress * weight;
    weights += weight;
  }
  const status = states.find(state => rows.some(row => row.status === state)) ?? "pending";
  return { status, progress: status === "done" ? 1 : Math.min(0.9999, sum / weights) };
}

export function taskModel(tree?: TimelineTree) {
  const children = new Map<string | null, TimelineTask[]>();
  for (const task of tree?.tasks ?? []) {
    if (task.status === "retired") continue;
    const siblings = children.get(task.parent);
    if (siblings) siblings.push(task);
    else children.set(task.parent, [task]);
  }
  const roots = children.get(null) ?? [];
  const stack = roots.slice().reverse();
  const byId = new Map<string, TaskRow>();
  while (stack.length) {
    const task = stack.pop()!;
    if (byId.has(task.id)) continue;
    const parent = task.parent === null ? undefined : byId.get(task.parent);
    const nested = children.get(task.id) ?? [];
    byId.set(task.id, {
      task, depth: parent ? parent.depth + 1 : 0, group: nested.length > 0,
      priority: task.priority ?? parent?.priority ?? null, status: task.status,
      progress: task.status === "done" ? 1 : Math.min(0.9999, task.done[0] / task.done[1]),
    });
    for (let i = nested.length - 1; i >= 0; i--) stack.push(nested[i]!);
  }
  const rows = [...byId.values()];
  const aggregate = (tasks: TimelineTask[]) => measure(tasks.map(task => byId.get(task.id)!));
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (row.group) Object.assign(row, aggregate(children.get(row.task.id)!));
  }
  const leaves = rows.filter(row => !row.group);
  const counts = states.map(status => ({ status, count: leaves.filter(row => row.status === status).length })).filter(s => s.count);
  const completed = counts.find(item => item.status === "done")?.count ?? 0;
  return { ...aggregate(roots), rows, byId, counts, total: leaves.length, completed };
}

export function visibleTasks(rows: TaskRow[], collapsed: ReadonlySet<string>) {
  let hiddenBelow = Infinity;
  return rows.filter(row => {
    if (row.depth > hiddenBelow) return false;
    hiddenBelow = collapsed.has(row.task.id) ? row.depth : Infinity;
    return true;
  });
}

export function currentTree(view: SessionTimelineValue) {
  return view.trees.find(t => t.id === view.activeTreeId) ?? view.trees.at(-1);
}

export function timelineSummary(view: SessionTimelineValue): { progress: number | null; title: string } {
  const tree = currentTree(view);
  const { rows, progress, status } = taskModel(tree);
  const current = rows.filter(row => !row.group && row.status === status);
  if (!current[0]) return { progress: null, title: view.error ? "时间线暂不可用" : "等待创建任务" };
  const title = current[0].task.title;
  if (status === "done") return { progress, title: `已完成 · ${tree?.title}` };
  if (status !== "active") return { progress, title: `${statusLabels[status]} · ${title}` };
  return { progress, title: current.length > 1 ? `${title} 等 ${current.length} 项` : title };
}

export function targetKey(target: TimelineTarget): string {
  if (target.kind === "report") return JSON.stringify(["report", target.report]);
  return JSON.stringify([target.kind, target.tree, target.kind === "task" ? target.task : null]);
}

// The host also holds overlapping branch requests for two minutes. Expiry only allows a manual retry.
export function taskControl(row: TaskRow, tree: TimelineTree, notes: TimelineAnnotation[], now: number) {
  const parents = new Map(tree.tasks.map(task => [task.id, task.parent]));
  function contains(parent: string, child: string) {
    let id: string | null = child;
    while (id !== null) {
      if (id === parent) return true;
      id = parents.get(id) ?? null;
    }
    return false;
  }
  const pending = notes.findLast(({ control, target, createdAt }) => control?.outcome === null && now - createdAt < 120_000 &&
    target.kind !== "report" && target.tree === tree.id &&
    (target.kind === "tree" || contains(target.task, row.task.id) || contains(row.task.id, target.task)));
  const latest = pending ?? notes.findLast(({ control, target }) => control && target.kind === "task" &&
    target.tree === tree.id && target.task === row.task.id);
  const control = latest?.control;
  const waitingUntil = latest && control?.outcome === null ? latest.createdAt + 120_000 : 0;
  const retry = control?.outcome === null || control?.outcome?.status === "answered";
  const intent = retry ? control.action : row.status === "active" ? "pause" : "resume";
  const verb = intent === "pause" ? "暂停" : "继续";
  const waiting = now < waitingUntil;
  const related = latest?.target.kind !== "task" || latest.target.task !== row.task.id;
  const label = waiting ? `${related ? "关联任务的" : ""}${verb}请求待确认` : `${retry ? "重新" : ""}请求${verb}`;
  return { intent, verb, waiting, waitingUntil, label };
}
