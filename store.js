/* データ層。状態遷移はすべてここに集約し、app.js は描画に専念する。
 *
 * 保存先は localStorage だけ。サーバを持たないので、
 * 公開URLで誰が使ってもデータが混ざらないし、外に漏れない。
 *
 * ここが tests/store.test.mjs の対象。守る不変条件は3つ。
 *   - 今日の枠は3つを超えない (Rule of 3)
 *   - 実行中のフォーカスセッションは同時に1つ (WIP=1)
 *   - 「今日」の境界は午前4時
 */

window.Store = (function () {
  "use strict";

  const KEY = "imakore.v1";
  const SLOT_COUNT = 3;
  const ROLLOVER_HOUR = 4; // 深夜作業中に「今日」が切り替わらないように
  const ARCHIVE_DAYS = 7;
  const DEFAULT_FOCUS_SECONDS = 5 * 60; // 25分ではなく5分。着手の要求量を最小に

  const empty = () => ({
    v: 1,
    nextId: 1,
    tasks: [],
    sessions: [],
    celebratedDay: null, // 「今日の3つを片付けた」演出を出した日
  });

  let db = null;

  function load() {
    if (db) return db;
    try {
      const raw = localStorage.getItem(KEY);
      db = raw ? JSON.parse(raw) : empty();
      if (!db.tasks || !db.sessions) db = empty();
    } catch (e) {
      db = empty();
    }
    return db;
  }

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(db));
    } catch (e) {
      /* 容量超過など。書けなくても画面は動かし続ける。 */
    }
  }

  /* 2つのタブで開いたときに互いの変更を上書きし合わないようにする。
     「思いつきを別タブで書き捨てる」は普通に起きる使い方なので必須。

     経路は2つ用意する。storage イベントだけに頼ると、
     ブラウザや環境によって届かないことがあるため。
       1. storage イベント … 2枚を並べて表示している場合に即反映
       2. タブの再表示     … 切り替えて使う場合。こちらが主経路 */
  const listeners = [];

  function refresh() {
    const before = db && JSON.stringify(db);
    db = null;
    load();
    if (before === JSON.stringify(db)) return; // 中身が同じなら何もしない
    listeners.forEach(function (fn) {
      fn();
    });
  }

  window.addEventListener("storage", function (e) {
    // key が null なのは localStorage.clear() のとき
    if (e.key === KEY || e.key === null) refresh();
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) refresh();
  });

  window.addEventListener("pageshow", refresh);

  function onExternalChange(fn) {
    listeners.push(fn);
  }

  const now = () => new Date();
  const iso = (d) => (d ? d.toISOString() : null);
  const parse = (s) => (s ? new Date(s) : null);

  /* 「今日」の定義はここ1箇所。ROLLOVER_HOUR を引いた日付を返す。 */
  function dayKey(d) {
    d = d || now();
    const x = new Date(d.getTime() - ROLLOVER_HOUR * 3600 * 1000);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(
      x.getDate()
    ).padStart(2, "0")}`;
  }

  function dayStartedAt(key) {
    const [y, m, d] = (key || dayKey()).split("-").map(Number);
    return new Date(y, m - 1, d, ROLLOVER_HOUR, 0, 0, 0);
  }

  // ------------------------------------------------------------------ 取得

  const byStatus = (s) => load().tasks.filter((t) => t.status === s);

  function todayTasks() {
    return byStatus("today").sort((a, b) => a.slot_order - b.slot_order);
  }

  function todaySlots() {
    const slots = new Array(SLOT_COUNT).fill(null);
    todayTasks().forEach((t) => {
      if (t.slot_order >= 1 && t.slot_order <= SLOT_COUNT) slots[t.slot_order - 1] = t;
    });
    return slots;
  }

  /* 新しいものが上。時刻はミリ秒までしか無く、続けて書き捨てると
     同じ値になり得るので、id を第二キーにして順序を確定させる。 */
  const newestFirst = (field) => (a, b) =>
    parse(b[field]) - parse(a[field]) || b.id - a.id;

  /* 並びは created_at ではなく touched_at。
   *
   * 一度に7件しか見せないので、順序は「最近さわったもの」でないと
   * 意味がない。とくに、間が空いて枠から戻したタスクは作成日が古く、
   * created_at 順だと畳まれた側に沈んでしまう。それでは
   * 「まだやるならその場で拾える」という復帰の設計が成立しない。 */
  function inboxTasks() {
    return byStatus("inbox").sort(newestFirst("touched_at"));
  }

  const getTask = (id) => load().tasks.find((t) => t.id === Number(id)) || null;

  function activeSession() {
    return load().sessions.find((s) => !s.ended_at) || null;
  }

  function freeSlots() {
    return todaySlots()
      .map((t, i) => (t === null ? i + 1 : null))
      .filter((n) => n !== null);
  }

  function focusSeconds(task) {
    return load()
      .sessions.filter((s) => s.task_id === task.id)
      .reduce((sum, s) => sum + elapsed(s), 0);
  }

  function elapsed(session) {
    const end = session.ended_at ? parse(session.ended_at) : now();
    return Math.max(0, Math.floor((end - parse(session.started_at)) / 1000));
  }

  // ------------------------------------------------- キャプチャ / 振り分け

  /* バリデーションは空文字チェックのみ。ここに検証を増やすと
     「書き捨て」の摩擦がゼロでなくなり、機能が死ぬ。 */
  function capture(title, slot) {
    title = (title || "").trim();
    if (!title) return null;
    const d = load();
    const t = {
      id: d.nextId++,
      title: title.slice(0, 255),
      first_step: null,
      status: "inbox",
      slot_order: null,
      today_key: null,
      created_at: iso(now()),
      touched_at: iso(now()),
      completed_at: null,
      distraction_count: 0,
    };
    d.tasks.push(t);
    save();
    /* 空き枠から書いた場合は、そのまま今日の枠へ。
       「書く → 一覧から昇格」の2手を踏ませない。 */
    if (slot) placeInSlot(t, Number(slot));
    return t;
  }

  /* 空きが無ければ occupants を返す。呼び出し側で
     「どれと入れ替える？」に変換する。行き止まりのエラーにしない。 */
  function promoteToToday(id) {
    const t = getTask(id);
    if (!t) return null;
    if (t.status === "today") return t;
    const free = freeSlots();
    if (!free.length) return { slotFull: true, occupants: todayTasks() };
    return placeInSlot(t, free[0]);
  }

  /* 今日の枠の中で位置だけ入れ替える。
   *
   * swapSlot は「その枠に入れる」なので、住人を「あとで」へ追い出す。
   * 「いま向き合うのをこっちにする」という操作でそれをやると、
   * 相手が今日の枠から降ろされてしまう。どちらも今日のままにする。 */
  function exchangeSlots(aId, bId) {
    const a = getTask(aId);
    const b = getTask(bId);
    if (!a || !b || a.status !== "today" || b.status !== "today") return null;
    const tmp = a.slot_order;
    a.slot_order = b.slot_order;
    b.slot_order = tmp;
    a.touched_at = iso(now());
    save();
    return a;
  }

  const swapSlot = (id, slot) => {
    const t = getTask(id);
    return t ? placeInSlot(t, Number(slot)) : null;
  };

  function placeInSlot(task, slot) {
    if (slot < 1 || slot > SLOT_COUNT) return task;
    todayTasks()
      .filter((t) => t.slot_order === slot && t.id !== task.id)
      .forEach((occ) => {
        occ.status = "inbox";
        occ.slot_order = null;
        occ.today_key = null;
        occ.touched_at = iso(now());
      });
    task.status = "today";
    task.slot_order = slot;
    task.today_key = dayKey();
    task.touched_at = iso(now());
    save();
    return task;
  }

  function demoteToInbox(id) {
    const t = getTask(id);
    if (!t) return null;
    const s = activeSession();
    if (s && s.task_id === t.id) stopFocus("dropped");
    t.status = "inbox";
    t.slot_order = null;
    t.today_key = null;
    t.touched_at = iso(now());
    save();
    return t;
  }

  function updateTask(id, fields) {
    const t = getTask(id);
    if (!t) return null;
    if (fields.title !== undefined && fields.title.trim())
      t.title = fields.title.trim().slice(0, 255);
    if (fields.first_step !== undefined)
      t.first_step = (fields.first_step || "").trim().slice(0, 255) || null;
    t.touched_at = iso(now());
    save();
    return t;
  }

  /* 決断麻痺を回避するため、今日の枠から1つ勝手に選ぶ。 */
  function roulette() {
    const c = todayTasks();
    return c.length ? c[Math.floor(Math.random() * c.length)] : null;
  }

  // ---------------------------------------------------- フォーカス (WIP=1)

  function startFocus(id, seconds) {
    const t = getTask(id);
    if (!t) return null;
    const d = load();
    const existing = activeSession();
    if (existing) {
      if (existing.task_id === t.id) {
        // 連打では新セッションを作らない。時間の明示指定だけ反映する。
        if (seconds != null && existing.planned_seconds !== seconds) {
          existing.planned_seconds = seconds;
          save();
        }
        return existing;
      }
      close(existing, "switched");
    }
    if (t.status !== "today") promoteToToday(t.id);
    const s = {
      id: d.nextId++,
      task_id: t.id,
      started_at: iso(now()),
      ended_at: null,
      planned_seconds: seconds == null ? DEFAULT_FOCUS_SECONDS : seconds,
      outcome: null,
      /* このセッションで何に手をつけたか。
         first_step は「最初の一歩」ではなく「いま指している次の一歩」で、
         一歩終えるたびに書き換わる。書き換える前にここへ写しておかないと、
         何を積み上げたのかが残らない。 */
      step: t.first_step || null,
    };
    d.sessions.push(s);
    t.touched_at = iso(now());
    save();
    return s;
  }

  /* 5分経過後の「まだいける」。以降はカウントアップにして鳴らさない
     （過集中を強制的に切断しない）。 */
  function extendFocus() {
    const s = activeSession();
    if (!s) return null;
    s.planned_seconds = null;
    save();
    return s;
  }

  function stopFocus(outcome) {
    const s = activeSession();
    if (!s) return null;
    close(s, outcome || "paused");
    save();
    return s;
  }

  function close(session, outcome) {
    session.ended_at = iso(now());
    session.outcome = outcome;
  }

  /* 集中中に書き捨てが発生した回数を記録する（自己観察用）。 */
  function noteDistraction() {
    const s = activeSession();
    if (!s) return;
    const t = getTask(s.task_id);
    if (t) {
      t.distraction_count = (t.distraction_count || 0) + 1;
      save();
    }
  }

  /* 一歩すすんだ。タスクは完了させない。
   *
   * 「アプリを実装する」に「設計案を書く」と書いて始め、設計案を書き終えた。
   * 終わったのは一歩であってタスクではない。ここを分けないと、
   * 一歩やっただけでタスクが片付いたことになり、
   * 「今日やったこと」が信用できなくなる。
   *
   * 次の一歩は、いま一歩終えたこの瞬間がいちばん明確なので、
   * ここで受け取って first_step を書き換える。書かなくてもよい。
   */
  function advanceStep(id, nextStep) {
    const t = getTask(id);
    if (!t) return null;
    const s = activeSession();
    if (s && s.task_id === t.id) close(s, "step");
    t.first_step = (nextStep || "").trim().slice(0, 255) || null;
    t.touched_at = iso(now());
    save();
    return t;
  }

  /** そのタスクで積み上げた歩み（新しい順） */
  function stepsOf(taskId) {
    return load()
      .sessions.filter(
        (s) => s.task_id === Number(taskId) && s.outcome === "step" && s.step
      )
      .sort(newestFirst("started_at"));
  }

  /** 何歩すすんだか */
  const stepCount = (taskId) => stepsOf(taskId).length;

  /** 今日すすんだ歩み（完了していないタスクの前進も見せるため） */
  function stepsToday() {
    const since = dayStartedAt();
    return load()
      .sessions.filter(
        (s) => s.outcome === "step" && s.step && parse(s.started_at) >= since
      )
      .sort(newestFirst("started_at"))
      .map((s) => ({ ...s, task: getTask(s.task_id) }))
      .filter((s) => s.task);
  }

  function completeTask(id) {
    const t = getTask(id);
    if (!t) return null;
    const s = activeSession();
    if (s && s.task_id === t.id) close(s, "done");
    t.status = "done";
    t.completed_at = iso(now());
    t.slot_order = null;
    t.touched_at = iso(now());
    save();
    return t;
  }

  /* いま向き合う1つ。
   *
   * アプリの名前が「いま、これ」なのに、これまで画面は等価な3枚を
   * 並べていた。3枠の役割は待ち行列ではなく「その日の総量に蓋をすること」
   * なので枠数は減らさないが、そのうちどれが「いま」なのかは示す必要がある。
   * 情報自体は前からあった（はじめるを押せば決定的に1つ選ばれていた）。
   *
   * 集中中ならそのタスク。でなければ枠の若い順。
   */
  function currentTask() {
    const s = activeSession();
    if (s) {
      const t = getTask(s.task_id);
      if (t && t.status === "today") return t;
    }
    return todayTasks()[0] || null;
  }

  /** 「いま、これ」以外で、今日の枠に残っているもの */
  function restOfToday() {
    const cur = currentTask();
    return todayTasks().filter((t) => !cur || t.id !== cur.id);
  }

  function nextTodayTask(afterId) {
    const list = todayTasks();
    if (!list.length) return null;
    const ids = list.map((t) => t.id);
    const i = ids.indexOf(Number(afterId));
    return i === -1 ? list[0] : list[(i + 1) % list.length];
  }

  // ------------------------------------------------------- ログ / 片付け

  function doneToday() {
    const since = dayStartedAt();
    return byStatus("done")
      .filter((t) => t.completed_at && parse(t.completed_at) >= since)
      .sort(newestFirst("completed_at"));
  }

  /* 完了しなかった分も含める。「予定通りいかなくても、これだけ動いた」
     を見せるのが目的。 */
  function movedSecondsToday() {
    const since = dayStartedAt();
    return load()
      .sessions.filter((s) => parse(s.started_at) >= since)
      .reduce((sum, s) => sum + elapsed(s), 0);
  }

  /* 放置された Inbox を静かにお蔵入りに。削除はしない。 */
  /* 前回の「今日の3つ」を静かに「あとで」へ戻す。
   *
   * ADHDのリスト離脱は、ある日やめるのではなく連鎖で進む。
   * 開かない日ができる → 戻るコストが跳ね上がる → そこで永久離脱、
   * という順序で、確定するのは最後の一歩。
   *
   * 5日ぶりに開いて5日前の「今日の3つ」がそのまま残っていると、
   * 画面が「お前はこれをやらなかった」と告げてくるうえに、
   * 全部を仕分け直さないと再開できない。ここが最大の離脱点。
   *
   * だから戻るときの決断をゼロにする。枠は空け、前回の3つは
   * touched_at を更新して「あとで」の先頭へ置く。まだやるなら
   * その場で拾えるし、拾わなければ通常どおり7日で退避される。
   * 空いた日数は数えないし、表示もしない。それ自体が責めになる。
   */
  function rolloverStaleToday() {
    const today = dayKey();
    // 集中中のタスクは動かさない。深夜4時をまたいで作業していると、
    // 手をつけている最中に足元から枠が抜かれることになる。
    const busy = activeSession();
    const stale = todayTasks().filter(
      (t) => t.today_key !== today && !(busy && busy.task_id === t.id)
    );
    stale.forEach((t) => {
      t.status = "inbox";
      t.slot_order = null;
      t.today_key = null;
      t.touched_at = iso(now()); // 戻した直後に自動退避されないように
    });
    if (stale.length) save();
    return stale.length;
  }

  function sweepArchive() {
    const cutoff = now().getTime() - ARCHIVE_DAYS * 86400 * 1000;
    const stale = byStatus("inbox").filter((t) => parse(t.touched_at).getTime() < cutoff);
    stale.forEach((t) => (t.status = "archived"));
    if (stale.length) save();
    return stale.length;
  }

  const archivedCount = () => byStatus("archived").length;

  /* 「あとで」に一度に見せる件数。
   *
   * Inbox の仕事は「頭から出すこと」であって「後で見返すこと」ではない。
   * 全部見せると債務台帳になり、開くこと自体が嫌になる。
   * 書き捨てたものを全部覚えている必要はない。 */
  const INBOX_VISIBLE = 7;

  /** 直近ぶんと、畳んでおくぶんに分ける */
  function inboxSplit() {
    const all = inboxTasks();
    return { visible: all.slice(0, INBOX_VISIBLE), hidden: all.slice(INBOX_VISIBLE) };
  }

  /* これまでに片付けた累積。
   *
   * 間が空いた後に戻ってくる理由が要る。ただし率や目標にはしない。
   * 「1日◯個」にした瞬間、達成できない日が失敗になる。
   * 数えるのは積み上がった数だけ。 */
  function totals() {
    const done = byStatus("done");
    const since = new Date(Date.now() - 13 * 864e5); // 今日を含む14日
    return {
      all: done.length,
      recent: done.filter((t) => t.completed_at && parse(t.completed_at) >= since)
        .length,
      seconds: load().sessions.reduce((sum, s) => sum + elapsed(s), 0),
    };
  }

  const archivedTasks = () => byStatus("archived").sort(newestFirst("touched_at"));

  /* やらないと決めたものを退避する。
   *
   * 「完了」で消すと自分に嘘をつくことになり、「今日やったこと」が
   * 信用できなくなる。勢いで足して後から降ろすのは日常なので、
   * 降ろす道を用意しておく。消さずに戻せる形にする。
   */
  function dropTask(id) {
    const t = getTask(id);
    if (!t) return null;
    const s = activeSession();
    if (s && s.task_id === t.id) stopFocus("dropped");
    t.status = "archived";
    t.slot_order = null;
    t.today_key = null;
    t.touched_at = iso(now());
    save();
    return t;
  }

  /** お蔵入りから「あとで」へ戻す */
  function restoreTask(id) {
    const t = getTask(id);
    if (!t) return null;
    t.status = "inbox";
    t.touched_at = iso(now()); // 戻した直後にまた自動退避されないように
    save();
    return t;
  }

  /* 「今日の3つが空になった」演出を出してよいかを判定し、出すなら記録する。
   *
   * 1日1回に絞る。ADHDでは「1つ足して1つ片付ける」を繰り返す使い方が
   * 普通に起きるので、そのたびに大きな演出を出すと数回で価値が擦り切れる。
   * ここが擦り切れると、アプリ全体の勝ち条件が消える。
   */
  function claimDayCelebration(clearedFromToday) {
    const d = load();
    const today = dayKey();
    // 「あとで」から直接片付けただけでは出さない。今日の枠は元から
    // 空なので、条件だけ見ると成立してしまう。
    if (!clearedFromToday) return false;
    if (d.celebratedDay === today) return false;
    if (todayTasks().length > 0) return false; // まだ残っている
    if (doneToday().length === 0) return false; // 今日は何も終えていない
    d.celebratedDay = today;
    save();
    return true;
  }

  function reset() {
    db = empty();
    save();
  }

  return {
    SLOT_COUNT, DEFAULT_FOCUS_SECONDS,
    dayKey, todaySlots, todayTasks, inboxTasks, getTask, activeSession,
    freeSlots, focusSeconds, elapsed,
    capture, promoteToToday, swapSlot, demoteToInbox, updateTask, roulette,
    startFocus, extendFocus, stopFocus, noteDistraction, completeTask,
    nextTodayTask, doneToday, movedSecondsToday, sweepArchive, archivedCount,
    archivedTasks, dropTask, restoreTask, rolloverStaleToday,
    advanceStep, stepsOf, stepCount, stepsToday, currentTask, restOfToday,
    exchangeSlots,
    INBOX_VISIBLE, inboxSplit, totals,
    claimDayCelebration, reset, onExternalChange,
  };
})();
