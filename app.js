// シンプルな ToDo リスト — localStorage で保存
const STORAGE_KEY = "simple-todo-app";
// 折りたたみ状態は端末ごとの見た目の話なので、同期せず端末内だけに持つ
const COLLAPSE_KEY = "simple-todo-collapsed";

const form = document.getElementById("todo-form");
const input = document.getElementById("todo-input");
const dateInput = document.getElementById("todo-date");
const priorityInput = document.getElementById("todo-priority");
const todaySection = document.getElementById("today-section");
const todayFolders = document.getElementById("today-folders");
const todayList = document.getElementById("today-list");
const todayCount = document.getElementById("today-count");
const topRow = document.getElementById("top-row");
const overdueSection = document.getElementById("overdue-section");
const overdueFolders = document.getElementById("overdue-folders");
const overdueList = document.getElementById("overdue-list");
const overdueCount = document.getElementById("overdue-count");
const activeFolders = document.getElementById("active-folders");
const activeList = document.getElementById("active-list");
const doneList = document.getElementById("done-list");
const activeEmpty = document.getElementById("active-empty");
const doneEmpty = document.getElementById("done-empty");
const activeCount = document.getElementById("active-count");
const doneCount = document.getElementById("done-count");
const countEl = document.getElementById("count");
const clearDoneBtn = document.getElementById("clear-done");

const folderNewBtn = document.getElementById("folder-new-btn");
const folderPanel = document.getElementById("folder-panel");
const folderPanelTitle = document.getElementById("folder-panel-title");
const folderMeta = document.getElementById("folder-meta");
const folderNameInput = document.getElementById("folder-name");
const folderDueInput = document.getElementById("folder-due");
const folderItemsInput = document.getElementById("folder-items");
const folderSaveBtn = document.getElementById("folder-save");
const folderCancelBtn = document.getElementById("folder-cancel");

/** @type {{id: string, text: string, done: boolean, due: string|null, folderId: string|null, priority: "high"|"mid"|"low"|null, updatedAt: number}[]} */
let todos = [];
/** @type {{id: string, name: string, due: string|null, updatedAt: number}[]} */
let folders = [];
/** 削除済みタスク／フォルダの記録（同期で削除を反映するため）: { [id]: 削除時刻 } */
let tombstones = {};
/** 折りたたみ中のフォルダ id */
let collapsed = new Set();

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function normalize(t) {
  // updatedAt は同期のマージで新旧を比較する値なので、必ず数値にしておく。
  // （id は文字列なので、代わりに入れると比較が壊れる）
  const updatedAt = Number(t.updatedAt);
  return {
    id: t.id || uid(),
    text: t.text,
    done: !!t.done,
    due: t.due || null,
    folderId: t.folderId || null,
    priority: normalizePriority(t),
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

// 重要度。旧版の「青文字（color: blue）」は、同じ青で表示される「低」として引き継ぐ
const PRIORITIES = {
  high: "高",
  mid: "中",
  low: "低",
};

function normalizePriority(t) {
  if (t.priority && PRIORITIES[t.priority]) return t.priority;
  if (t.color === "blue") return "low";
  return null;
}

function normalizeFolder(f) {
  const updatedAt = Number(f.updatedAt);
  return {
    id: f.id || uid(),
    name: f.name || "(名称未設定)",
    due: f.due || null,
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(raw)) {
      // 旧フォーマット（配列）からの移行。updatedAt を持たないので現在時刻を打つ
      const now = Date.now();
      todos = raw.map((t) => normalize({ ...t, updatedAt: t.updatedAt || now }));
      folders = [];
      tombstones = {};
      save();
    } else if (raw && Array.isArray(raw.todos)) {
      todos = raw.todos.map(normalize);
      folders = (raw.folders || []).map(normalizeFolder);
      tombstones = raw.tombstones || {};
    } else {
      todos = [];
      folders = [];
      tombstones = {};
    }
  } catch (e) {
    console.error("保存データの読み込みに失敗しました", e);
    todos = [];
    folders = [];
    tombstones = {};
  }
  dropOrphans();
}

// 存在しないフォルダを指すタスクは、フォルダなしとして扱う（同期の行き違い対策）
function dropOrphans() {
  const ids = new Set(folders.map((f) => f.id));
  for (const t of todos) {
    if (t.folderId && !ids.has(t.folderId)) t.folderId = null;
  }
}

function save() {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ todos, folders, tombstones })
  );
}

function loadCollapsed() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSE_KEY));
    collapsed = new Set(Array.isArray(raw) ? raw : []);
  } catch {
    collapsed = new Set();
  }
}

function saveCollapsed() {
  localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed]));
}

function scheduleSync() {
  if (window.DriveSync) window.DriveSync.scheduleSync();
}

// 並び順：重要度の高い順（高→中→低→なし）、同じ重要度の中では期限の早い順
const PRIORITY_RANK = { high: 0, mid: 1, low: 2 };
function byPriorityThenDue(a, b) {
  const ra = a.priority in PRIORITY_RANK ? PRIORITY_RANK[a.priority] : 3;
  const rb = b.priority in PRIORITY_RANK ? PRIORITY_RANK[b.priority] : 3;
  if (ra !== rb) return ra - rb;
  return byDue(a, b);
}

// 期限ありを日付の昇順に、期限なしは末尾に並べる
function byDue(a, b) {
  if (a.due && b.due) return a.due < b.due ? -1 : a.due > b.due ? 1 : 0;
  if (a.due) return -1;
  if (b.due) return 1;
  return 0;
}

function formatDue(due) {
  const d = new Date(due + "T00:00:00");
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function todayYmd() {
  const t = new Date();
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(
    2,
    "0"
  )}-${String(t.getDate()).padStart(2, "0")}`;
}

function isToday(due) {
  return due === todayYmd();
}

function isOverdue(due) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return new Date(due + "T00:00:00") < today;
}

function dueBadge(due, done) {
  const el = document.createElement("span");
  el.className = "todo-due";
  el.textContent = "📅 " + formatDue(due);
  if (!done && isOverdue(due)) el.classList.add("overdue");
  return el;
}

// 期限の表示をタップするとカレンダーが開き、日付を変えられる。
// 期限がないときは「＋期限」を出す（showAdd が true のとき）。
// 見えない date 入力を表示の上に重ねているので、スマホでは OS のカレンダーが開く。
function createDueEditor(due, done, onChange, showAdd) {
  if (!due && !showAdd) return null;
  const wrap = document.createElement("label");
  wrap.className = "due-edit";
  wrap.title = due ? "タップして期限を変更" : "期限を付ける";

  let shown;
  if (due) {
    shown = dueBadge(due, done);
  } else {
    shown = document.createElement("span");
    shown.className = "todo-due due-add";
    shown.textContent = "📅＋期限";
  }

  const input = document.createElement("input");
  input.type = "date";
  input.className = "due-edit-input";
  input.value = due || "";
  input.setAttribute("aria-label", due ? "期限を変更" : "期限を付ける");
  // PC のブラウザでは、入力欄を押しただけではカレンダーが開かないことがあるので明示的に開く
  input.addEventListener("click", (e) => {
    e.stopPropagation();
    if (typeof input.showPicker === "function") {
      try {
        input.showPicker();
      } catch (_) {
        /* 対応していないブラウザはそのまま */
      }
    }
  });
  input.addEventListener("change", () => onChange(input.value || null));

  wrap.append(shown, input);
  return wrap;
}

// 重要度の選択欄。選んだ重要度の色で表示され、スマホでは OS の選択画面が開く
function createPrioritySelect(todo) {
  const sel = document.createElement("select");
  sel.className = "prio-select" + (todo.priority ? " prio-" + todo.priority : "");
  sel.title = "重要度";
  sel.setAttribute("aria-label", "重要度");
  const options = [["", "－"], ["high", "高"], ["mid", "中"], ["low", "低"]];
  for (const [value, label] of options) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    sel.appendChild(opt);
  }
  sel.value = todo.priority || "";
  sel.addEventListener("change", () => setPriority(todo.id, sel.value));
  return sel;
}

function createItem(todo) {
  const li = document.createElement("li");
  li.className =
    "todo-item" +
    (todo.done ? " done" : "") +
    (todo.priority ? " prio-" + todo.priority : "");

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = todo.done;
  checkbox.addEventListener("change", () => toggle(todo.id));

  const body = document.createElement("div");
  body.className = "todo-body";

  const span = document.createElement("span");
  span.className = "todo-text";
  span.textContent = todo.text;
  body.appendChild(span);

  // フォルダ外の未完了タスクには、期限がなくても「＋期限」を出す
  const dueEl = createDueEditor(
    todo.due,
    todo.done,
    (v) => setDue(todo.id, v),
    !todo.done && !todo.folderId
  );
  if (dueEl) body.appendChild(dueEl);

  const delBtn = document.createElement("button");
  delBtn.className = "delete-btn";
  delBtn.textContent = "✕";
  delBtn.setAttribute("aria-label", "削除");
  delBtn.addEventListener("click", () => remove(todo.id));

  li.append(checkbox, body, createPrioritySelect(todo), delBtn);
  return li;
}

function itemsOf(folderId) {
  return todos.filter((t) => t.folderId === folderId).sort(byPriorityThenDue);
}

function createFolderBlock(folder) {
  const items = itemsOf(folder.id);
  const doneN = items.filter((t) => t.done).length;
  const isCollapsed = collapsed.has(folder.id);

  const li = document.createElement("li");
  li.className = "folder" + (isCollapsed ? " collapsed" : "");

  const head = document.createElement("div");
  head.className = "folder-head";

  // 見出しの左側全体で開閉できるようにする（▼ は見た目の手がかり）
  const toggleBtn = document.createElement("span");
  toggleBtn.className = "folder-toggle";
  toggleBtn.textContent = isCollapsed ? "▶" : "▼";

  const name = document.createElement("span");
  name.className = "folder-name";
  name.textContent = "📁 " + folder.name;

  const openArea = document.createElement("button");
  openArea.className = "folder-open-area";
  openArea.setAttribute("aria-label", isCollapsed ? "展開する" : "折りたたむ");
  openArea.append(toggleBtn, name);
  openArea.addEventListener("click", () => {
    if (collapsed.has(folder.id)) collapsed.delete(folder.id);
    else collapsed.add(folder.id);
    saveCollapsed();
    render();
  });

  const progress = document.createElement("span");
  progress.className = "folder-progress";
  if (items.length > 0 && doneN === items.length) {
    progress.classList.add("complete");
  }
  progress.textContent = doneN + "/" + items.length;

  const addBtn = document.createElement("button");
  addBtn.className = "folder-add-btn";
  addBtn.textContent = "＋";
  addBtn.title = "このフォルダに追加";
  addBtn.setAttribute("aria-label", "このフォルダに追加");
  addBtn.addEventListener("click", () => openPanel(folder.id));

  const delBtn = document.createElement("button");
  delBtn.className = "delete-btn";
  delBtn.textContent = "✕";
  delBtn.title = "フォルダを削除";
  delBtn.setAttribute("aria-label", "フォルダを削除");
  delBtn.addEventListener("click", () => removeFolder(folder.id));

  const folderDue = createDueEditor(
    folder.due,
    items.length > 0 && doneN === items.length,
    (v) => setFolderDue(folder.id, v),
    true
  );
  head.append(openArea);
  if (folderDue) head.appendChild(folderDue);
  head.append(progress, addBtn, delBtn);
  li.appendChild(head);

  if (items.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-msg folder-empty";
    empty.textContent = "「＋」から項目を追加できます";
    li.appendChild(empty);
    return li;
  }

  const list = document.createElement("ul");
  list.className = "todo-list folder-items";
  for (const t of items) list.appendChild(createItem(t));
  li.appendChild(list);
  return li;
}

function render() {
  todayFolders.innerHTML = "";
  todayList.innerHTML = "";
  overdueFolders.innerHTML = "";
  overdueList.innerHTML = "";
  activeFolders.innerHTML = "";
  activeList.innerHTML = "";
  doneList.innerHTML = "";

  // フォルダの振り分け: 期限が今日 →「今日やること」、
  // 期限を過ぎて未完了の項目が残っている（または空）→「期限切れ」、それ以外 →「未完了」
  const folderDone = (f) => {
    const items = itemsOf(f.id);
    return items.length > 0 && items.every((t) => t.done);
  };
  const folderBucket = (f) => {
    if (f.due && isToday(f.due)) return "today";
    if (f.due && isOverdue(f.due) && !folderDone(f)) return "overdue";
    return "other";
  };
  const sortedFolders = [...folders].sort(byDue);
  const todayFolderList = sortedFolders.filter((f) => folderBucket(f) === "today");
  const overdueFolderList = sortedFolders.filter((f) => folderBucket(f) === "overdue");
  const otherFolderList = sortedFolders.filter((f) => folderBucket(f) === "other");

  // フォルダに属さないタスクの振り分け（未完了のものだけが今日／期限切れに入る）
  const loose = todos.filter((t) => !t.folderId);
  const looseBucket = (t) => {
    if (t.done) return "done";
    if (t.due && isToday(t.due)) return "today";
    if (t.due && isOverdue(t.due)) return "overdue";
    return "active";
  };
  const pick = (b) => loose.filter((t) => looseBucket(t) === b).sort(byPriorityThenDue);
  const todayLoose = pick("today");
  const overdueLoose = pick("overdue");
  const activeLoose = pick("active");
  const doneLoose = pick("done");

  for (const f of todayFolderList) todayFolders.appendChild(createFolderBlock(f));
  for (const t of todayLoose) todayList.appendChild(createItem(t));
  for (const f of overdueFolderList) overdueFolders.appendChild(createFolderBlock(f));
  for (const t of overdueLoose) overdueList.appendChild(createItem(t));
  for (const f of otherFolderList) activeFolders.appendChild(createFolderBlock(f));
  for (const t of activeLoose) activeList.appendChild(createItem(t));
  for (const t of doneLoose) doneList.appendChild(createItem(t));

  // 件数はフォルダ内の未完了も含めて数える
  const undoneIn = (list) =>
    list.reduce((n, f) => n + itemsOf(f.id).filter((t) => !t.done).length, 0);
  const todayN = todayLoose.length + undoneIn(todayFolderList);
  const overdueN = overdueLoose.length + undoneIn(overdueFolderList);
  const activeN = activeLoose.length + undoneIn(otherFolderList);

  const showToday = todayFolderList.length > 0 || todayLoose.length > 0;
  const showOverdue = overdueFolderList.length > 0 || overdueLoose.length > 0;
  todaySection.style.display = showToday ? "" : "none";
  overdueSection.style.display = showOverdue ? "" : "none";
  topRow.style.display = showToday || showOverdue ? "" : "none";
  todayCount.textContent = todayN;
  overdueCount.textContent = overdueN;
  activeEmpty.style.display =
    otherFolderList.length === 0 && activeLoose.length === 0 ? "block" : "none";
  doneEmpty.style.display = doneLoose.length === 0 ? "block" : "none";
  activeCount.textContent = activeN;
  doneCount.textContent = doneLoose.length;

  const remaining = todos.filter((t) => !t.done).length;
  countEl.textContent =
    todos.length === 0 ? "" : `残り ${remaining} 件 / 全 ${todos.length} 件`;
}

function addTodo(text, due, folderId, priority) {
  todos.push({
    id: uid(),
    text,
    done: false,
    due: due || null,
    folderId: folderId || null,
    priority: PRIORITIES[priority] ? priority : null,
    updatedAt: Date.now(),
  });
}

// 複数行のテキストを1行1タスクとして取り込む（空行は無視）
function addLines(text, folderId) {
  const lines = text
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  for (const line of lines) addTodo(line, null, folderId);
  return lines.length;
}

function toggle(id) {
  const todo = todos.find((t) => t.id === id);
  if (todo) {
    todo.done = !todo.done;
    todo.updatedAt = Date.now();
    save();
    render();
    scheduleSync();
  }
}

function setPriority(id, priority) {
  const todo = todos.find((t) => t.id === id);
  if (todo) {
    todo.priority = PRIORITIES[priority] ? priority : null;
    todo.updatedAt = Date.now();
    save();
    render();
    scheduleSync();
  }
}

function setDue(id, due) {
  const todo = todos.find((t) => t.id === id);
  if (todo && (todo.due || null) !== (due || null)) {
    todo.due = due || null;
    todo.updatedAt = Date.now();
    save();
    render();
    scheduleSync();
  }
}

function setFolderDue(id, due) {
  const folder = folders.find((f) => f.id === id);
  if (folder && (folder.due || null) !== (due || null)) {
    folder.due = due || null;
    folder.updatedAt = Date.now();
    save();
    render();
    scheduleSync();
  }
}

function remove(id) {
  todos = todos.filter((t) => t.id !== id);
  tombstones[id] = Date.now();
  save();
  render();
  scheduleSync();
}

function removeFolder(id) {
  const folder = folders.find((f) => f.id === id);
  if (!folder) return;
  const items = itemsOf(id);
  const msg =
    items.length === 0
      ? `フォルダ「${folder.name}」を削除しますか？`
      : `フォルダ「${folder.name}」と、中の ${items.length} 件をすべて削除しますか？`;
  if (!confirm(msg)) return;

  const now = Date.now();
  for (const t of items) tombstones[t.id] = now;
  tombstones[id] = now;
  todos = todos.filter((t) => t.folderId !== id);
  folders = folders.filter((f) => f.id !== id);
  collapsed.delete(id);
  saveCollapsed();
  save();
  render();
  scheduleSync();
}

// 完了済みの削除は「完了」カラムに見えているもの（フォルダ外）だけを対象にする。
// フォルダ内の完了項目は、持ち物リストの記録として残したいので消さない。
function clearDone() {
  const now = Date.now();
  const target = todos.filter((t) => t.done && !t.folderId);
  if (target.length === 0) return;
  for (const t of target) tombstones[t.id] = now;
  todos = todos.filter((t) => !(t.done && !t.folderId));
  save();
  render();
  scheduleSync();
}

/* ---- フォルダ作成／項目追加パネル ---- */

// null = 新規フォルダ作成 / 文字列 = そのフォルダへ項目を追加
let panelTarget = null;

function openPanel(folderId) {
  panelTarget = folderId || null;
  const isNew = !folderId;
  folderPanel.classList.remove("hidden");
  folderMeta.classList.toggle("hidden", !isNew);
  folderNewBtn.classList.add("hidden");

  if (isNew) {
    folderPanelTitle.textContent = "新しいフォルダ";
    folderSaveBtn.textContent = "作成";
    folderNameInput.value = "";
    folderDueInput.value = todayYmd();
  } else {
    const folder = folders.find((f) => f.id === folderId);
    folderPanelTitle.textContent = `「${folder ? folder.name : ""}」に追加`;
    folderSaveBtn.textContent = "追加";
  }
  folderItemsInput.value = "";
  folderPanel.scrollIntoView({ block: "nearest" });
  (isNew ? folderNameInput : folderItemsInput).focus();
}

function closePanel() {
  panelTarget = null;
  folderPanel.classList.add("hidden");
  folderNewBtn.classList.remove("hidden");
  folderNameInput.value = "";
  folderDueInput.value = "";
  folderItemsInput.value = "";
}

function submitPanel() {
  if (panelTarget) {
    const n = addLines(folderItemsInput.value, panelTarget);
    if (n === 0) {
      folderItemsInput.focus();
      return;
    }
    collapsed.delete(panelTarget);
    saveCollapsed();
  } else {
    const name = folderNameInput.value.trim();
    if (!name) {
      folderNameInput.focus();
      return;
    }
    const folder = {
      id: uid(),
      name,
      due: folderDueInput.value || null,
      updatedAt: Date.now(),
    };
    folders.push(folder);
    addLines(folderItemsInput.value, folder.id);
  }
  save();
  render();
  scheduleSync();
  closePanel();
}

folderNewBtn.addEventListener("click", () => openPanel(null));
folderCancelBtn.addEventListener("click", closePanel);
folderSaveBtn.addEventListener("click", submitPanel);
// 改行が項目の区切りなので、確定は Ctrl+Enter（スマホは「作成」ボタン）
folderItemsInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submitPanel();
});
folderNameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    folderItemsInput.focus();
  }
});

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text) return;
  addTodo(text, dateInput.value, null, priorityInput.value);
  save();
  render();
  scheduleSync();
  input.value = "";
  resetDateToToday();
  priorityInput.value = "";
  input.focus();
});

clearDoneBtn.addEventListener("click", clearDone);

// 期限欄は今日の日付を既定値にする。
// 開きっぱなしで日付をまたいだ場合も、未変更なら新しい「今日」に合わせる
let dateDefault = "";
function resetDateToToday() {
  dateDefault = todayYmd();
  dateInput.value = dateDefault;
}
resetDateToToday();
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (dateInput.value === dateDefault && dateDefault !== todayYmd()) {
    resetDateToToday();
    render(); // 「今日やること」の振り分けも日付に合わせて更新
  }
});

// Drive 同期モジュール用のインターフェース
window.TodoApp = {
  getState: () => ({
    todos: todos.map((t) => ({ ...t })),
    folders: folders.map((f) => ({ ...f })),
    tombstones: { ...tombstones },
  }),
  setState: (doc) => {
    todos = (doc.todos || []).map(normalize);
    folders = (doc.folders || []).map(normalizeFolder);
    tombstones = doc.tombstones || {};
    dropOrphans();
    save();
    render();
  },
};

// 読み込みは、ファイル内のすべての定数（重要度の一覧など）が用意できてから行う。
// 先に呼ぶと定数が未定義のまま例外になり、保存済みのタスクが読めず空で始まってしまう。
loadState();
loadCollapsed();
render();
