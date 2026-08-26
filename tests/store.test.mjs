/* ドメインロジックのテスト。
 *
 * 守りたい不変条件は3つ。
 *   - 今日の枠は3つを超えない (Rule of 3)
 *   - 実行中のフォーカスセッションは同時に1つ (WIP=1)
 *   - 「今日」の境界は午前4時
 *
 *     node --test tests/
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { freshStore, reopenWith, seed } from "./harness.mjs";

const setup = () => freshStore();

// ---------------------------------------------------------------- Rule of 3

test("空き枠の小さい番号から埋まる", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  assert.equal(Store.promoteToToday(a.id).slot_order, 1);
  assert.equal(Store.promoteToToday(b.id).slot_order, 2);
});

test("4件目は入らず、入れ替え候補を返す", () => {
  const { Store } = setup();
  const t = seed(Store, 4);
  t.slice(0, 3).forEach((x) => Store.promoteToToday(x.id));

  const r = Store.promoteToToday(t[3].id);
  // 行き止まりのエラーにせず「どれと入れ替える？」を出すため、住人を渡す
  assert.equal(r.slotFull, true);
  assert.equal(r.occupants.length, 3);
  assert.equal(Store.todayTasks().length, 3);
});

test("入れ替えると、押し出された方は「あとで」に戻る（消えない）", () => {
  const { Store } = setup();
  const t = seed(Store, 4);
  t.slice(0, 3).forEach((x) => Store.promoteToToday(x.id));

  Store.swapSlot(t[3].id, 2);

  assert.equal(Store.getTask(t[3].id).status, "today");
  assert.equal(Store.getTask(t[3].id).slot_order, 2);
  assert.equal(Store.getTask(t[1].id).status, "inbox");
  assert.equal(Store.getTask(t[1].id).slot_order, null);
  assert.equal(Store.todayTasks().length, 3);
});

test("完了すると枠が空き、次を入れられる", () => {
  const { Store } = setup();
  const t = seed(Store, 4);
  t.slice(0, 3).forEach((x) => Store.promoteToToday(x.id));

  Store.completeTask(t[0].id);

  assert.deepEqual(Store.freeSlots(), [1]);
  assert.equal(Store.promoteToToday(t[3].id).slot_order, 1);
});

test("「あとで」に戻すと枠が空く", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.promoteToToday(a.id);
  Store.demoteToInbox(a.id);
  assert.equal(Store.getTask(a.id).status, "inbox");
  assert.deepEqual(Store.freeSlots(), [1, 2, 3]);
});

test("枠の歯抜けを詰めない（1と3に入れたら2は空のまま）", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.swapSlot(a.id, 1);
  Store.swapSlot(b.id, 3);
  assert.deepEqual(
    Store.todaySlots().map((t) => (t ? t.id : null)),
    [a.id, null, b.id]
  );
});

// ------------------------------------------------------------------ WIP = 1

test("別タスクに切り替えても、実行中は常に1つ", () => {
  const h = setup();
  const [a, b] = seed(h.Store, 2);
  h.Store.startFocus(a.id);
  h.Store.startFocus(b.id);

  const db = h.dump();
  const running = db.sessions.filter((s) => !s.ended_at);
  assert.equal(running.length, 1);
  assert.equal(running[0].task_id, b.id);

  const closed = db.sessions.find((s) => s.task_id === a.id);
  assert.equal(closed.outcome, "switched");
});

test("同じタスクの再開始で新しいセッションを作らない（連打対策）", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  assert.equal(h.Store.startFocus(a.id).id, h.Store.startFocus(a.id).id);
  assert.equal(h.dump().sessions.length, 1);
});

test("時間を明示指定した再開始は、変更の意思として反映する", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.startFocus(a.id, 300);
  assert.equal(h.Store.startFocus(a.id, 1500).planned_seconds, 1500);
  assert.equal(h.dump().sessions.length, 1);
  // 時間を指定しない再開始は何も変えない
  assert.equal(h.Store.startFocus(a.id).planned_seconds, 1500);
});

test("「あとで」のタスクを開始すると、今日の枠へ自動で上がる", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.startFocus(a.id);
  assert.equal(Store.getTask(a.id).status, "today");
  assert.equal(Store.getTask(a.id).slot_order, 1);
});

test("完了すると実行中セッションが閉じる", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.startFocus(a.id);
  h.Store.completeTask(a.id);

  assert.equal(h.Store.activeSession(), null);
  assert.equal(h.dump().sessions[0].outcome, "done");
});

test("既定のフォーカスは25分ではなく5分", () => {
  // ADHDのボトルネックは継続ではなく着手。最初の要求量を最小にする。
  const { Store } = setup();
  const [a] = seed(Store, 1);
  assert.equal(Store.startFocus(a.id).planned_seconds, 300);
});

test("延長するとカウントアップへ移行する（以降は鳴らさない）", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.startFocus(a.id, 300);
  assert.equal(Store.extendFocus().planned_seconds, null);
});

test("集中中の書き捨ては、そのタスクの脱線として数える", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.startFocus(a.id);
  Store.noteDistraction();
  Store.noteDistraction();
  assert.equal(Store.getTask(a.id).distraction_count, 2);
  assert.equal(Store.getTask(b.id).distraction_count, 0);
});

test("集中中のタスクを「あとで」に戻すとセッションも止まる", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.startFocus(a.id);
  Store.demoteToInbox(a.id);
  assert.equal(Store.activeSession(), null);
});

// ------------------------------------------------------ 「今日」= 午前4時

test("日付の境界は午前4時（深夜に今日が消えない）", () => {
  const { Store } = setup();
  assert.equal(Store.dayKey(new Date(2026, 7, 26, 3, 59)), "2026-08-25");
  assert.equal(Store.dayKey(new Date(2026, 7, 26, 4, 1)), "2026-08-26");
  assert.equal(Store.dayKey(new Date(2026, 7, 26, 23, 30)), "2026-08-26");
});

test("「今日やったこと」は4時基準（2日前の完了は出ない）", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.completeTask(a.id);
  assert.deepEqual(h.Store.doneToday().map((t) => t.id), [a.id]);

  const db = h.dump();
  db.tasks[0].completed_at = new Date(Date.now() - 2 * 864e5).toISOString();
  assert.equal(reopenWith(db).Store.doneToday().length, 0);
});

// ---------------------------------------------------------- 自動お蔵入り

test("最近触ったものはお蔵入りにしない", () => {
  const { Store } = setup();
  seed(Store, 3);
  assert.equal(Store.sweepArchive(), 0);
  assert.equal(Store.inboxTasks().length, 3);
});

test("7日放置したものは、消さずにお蔵入りへ退避する", () => {
  const h = setup();
  const t = seed(h.Store, 2);
  const db = h.dump();
  db.tasks[0].touched_at = new Date(Date.now() - 8 * 864e5).toISOString();

  const s2 = reopenWith(db);
  assert.equal(s2.Store.sweepArchive(), 1);
  assert.equal(s2.Store.getTask(t[0].id).status, "archived");
  assert.equal(s2.Store.archivedCount(), 1);
  assert.equal(s2.Store.inboxTasks().length, 1);
  assert.equal(s2.dump().tasks.length, 2); // 消していない
});

test("今日の枠に入れたものは、何日経ってもお蔵入りにしない", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.promoteToToday(a.id);
  const db = h.dump();
  db.tasks[0].touched_at = new Date(Date.now() - 30 * 864e5).toISOString();

  const s2 = reopenWith(db);
  assert.equal(s2.Store.sweepArchive(), 0);
  assert.equal(s2.Store.getTask(a.id).status, "today");
});

// -------------------------------------------------------------- その他

test("空文字は保存しない", () => {
  const { Store } = setup();
  assert.equal(Store.capture("   "), null);
  assert.equal(Store.capture(""), null);
  assert.equal(Store.inboxTasks().length, 0);
});

test("枠を指定して書くと、「あとで」を経由せず直接その枠に入る", () => {
  const { Store } = setup();
  const t = Store.capture("資料をまとめる", 2);
  assert.equal(Store.getTask(t.id).status, "today");
  assert.equal(Store.getTask(t.id).slot_order, 2);
  assert.equal(Store.inboxTasks().length, 0);
});

test("ルーレットは今日の枠からだけ選ぶ", () => {
  const { Store } = setup();
  const [a, b, c] = seed(Store, 3);
  Store.promoteToToday(a.id);
  Store.promoteToToday(b.id);
  const picks = new Set(Array.from({ length: 40 }, () => Store.roulette().id));
  assert.ok([...picks].every((id) => id === a.id || id === b.id));
  assert.ok(!picks.has(c.id));
});

test("今日の枠が空ならルーレットは何も返さない", () => {
  const { Store } = setup();
  assert.equal(Store.roulette(), null);
});

test("「つぎ」は今日の枠を巡回する", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.promoteToToday(a.id);
  Store.promoteToToday(b.id);
  assert.equal(Store.nextTodayTask(a.id).id, b.id);
  assert.equal(Store.nextTodayTask(b.id).id, a.id);
});

test("動いた時間には、完了しなかった分も含める", () => {
  // 予定通りいかなくても「これだけ動いた」を見せるのが目的。
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.startFocus(a.id);
  const db = h.dump();
  db.sessions[0].started_at = new Date(Date.now() - 12 * 60000).toISOString();

  const s2 = reopenWith(db);
  s2.Store.stopFocus("paused");

  assert.equal(s2.Store.getTask(a.id).status, "today"); // 完了していない
  const moved = s2.Store.movedSecondsToday();
  assert.ok(moved >= 700 && moved <= 740, `moved=${moved}`);
});

test("first_step は空文字を渡すと消える", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { first_step: "freeeにログインする" });
  assert.equal(Store.getTask(a.id).first_step, "freeeにログインする");
  Store.updateTask(a.id, { first_step: "" });
  assert.equal(Store.getTask(a.id).first_step, null);
});

// ------------------------------------------------------------ 別タブ同期

test("別タブの書き込みを storage イベントで取り込む", () => {
  const h = setup();
  seed(h.Store, 1);
  assert.equal(h.Store.inboxTasks().length, 1);

  // 別タブが1件足した状況
  const db = h.dump();
  db.tasks.push({ ...db.tasks[0], id: 999, title: "別タブで書いたもの" });
  h.localStorage.setItem("imakore.v1", JSON.stringify(db));

  let notified = 0;
  h.Store.onExternalChange(() => notified++);
  h.fireStorage();

  assert.equal(h.Store.inboxTasks().length, 2);
  assert.equal(notified, 1);
});

test("タブが再表示されたときにも読み直す（storage イベントに頼らない）", () => {
  const h = setup();
  seed(h.Store, 1);
  const db = h.dump();
  db.tasks.push({ ...db.tasks[0], id: 999, title: "切り替え中に足されたもの" });
  h.localStorage.setItem("imakore.v1", JSON.stringify(db));

  let notified = 0;
  h.Store.onExternalChange(() => notified++);
  h.fireVisible();

  assert.equal(h.Store.inboxTasks().length, 2);
  assert.equal(notified, 1);
});

test("中身が変わっていなければ通知しない（入力中に画面が飛ばない）", () => {
  const h = setup();
  seed(h.Store, 1);
  let notified = 0;
  h.Store.onExternalChange(() => notified++);
  h.fireVisible();
  h.fireStorage();
  assert.equal(notified, 0);
});

test("壊れた localStorage から復帰する", () => {
  const h = freshStore({ "imakore.v1": "{壊れたJSON" });
  assert.deepEqual(h.Store.inboxTasks(), []);
  assert.ok(h.Store.capture("復帰後も書ける"));
  assert.equal(h.Store.inboxTasks().length, 1);
});

// ------------------------------------------- 「今日の3つを片付けた」演出

test("今日の枠が空になったら演出を出す", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.promoteToToday(a.id);
  assert.equal(Store.claimDayCelebration(true), false); // まだ残っている
  Store.completeTask(a.id);
  assert.equal(Store.claimDayCelebration(true), true);
});

test("演出は1日1回だけ（繰り返すと価値が擦り切れる）", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.promoteToToday(a.id);
  Store.completeTask(a.id);
  assert.equal(Store.claimDayCelebration(true), true);

  // 1つ足して1つ片付ける、を繰り返しても2回目は出ない
  Store.promoteToToday(b.id);
  Store.completeTask(b.id);
  assert.equal(Store.claimDayCelebration(true), false);
});

test("何も終えていない日には出さない", () => {
  const { Store } = setup();
  seed(Store, 2); // 「あとで」に積んだだけ
  assert.equal(Store.claimDayCelebration(true), false);
});

test("日が変われば、また出せる", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.promoteToToday(a.id);
  h.Store.completeTask(a.id);
  assert.equal(h.Store.claimDayCelebration(true), true);

  const db = h.dump();
  db.celebratedDay = "2020-01-01"; // 前に出したのは昔
  assert.equal(reopenWith(db).Store.claimDayCelebration(true), true);
});

test("「あとで」から直接片付けただけでは大きい演出を出さない", () => {
  // 今日の枠は元から空なので、条件だけ見ると成立してしまう。
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.completeTask(a.id);
  assert.equal(Store.todayTasks().length, 0);
  assert.equal(Store.doneToday().length, 1);
  assert.equal(Store.claimDayCelebration(false), false);
});

// -------------------------------------------------------- やめる / 戻す

test("やめたものは完了扱いにせず、お蔵入りへ退避する", () => {
  // 「完了」で消すと「今日やったこと」が信用できなくなる。
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.promoteToToday(a.id);
  Store.dropTask(a.id);

  assert.equal(Store.getTask(a.id).status, "archived");
  assert.equal(Store.doneToday().length, 0); // 実績を汚さない
  assert.deepEqual(Store.freeSlots(), [1, 2, 3]); // 枠は空く
  assert.equal(Store.archivedCount(), 1);
});

test("集中中のタスクをやめると、セッションも止まる", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.startFocus(a.id);
  Store.dropTask(a.id);
  assert.equal(Store.activeSession(), null);
});

test("お蔵入りから戻せる。戻した直後に再退避されない", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.dropTask(a.id);
  h.Store.restoreTask(a.id);

  assert.equal(h.Store.getTask(a.id).status, "inbox");
  assert.equal(h.Store.archivedCount(), 0);
  // touched_at が更新されているので、直後の掃除で消えない
  assert.equal(h.Store.sweepArchive(), 0);
});

test("お蔵入りは新しく触ったものが先頭", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.dropTask(a.id);
  Store.dropTask(b.id);
  assert.deepEqual(Store.archivedTasks().map((t) => t.id), [b.id, a.id]);
});

test("タスク名を後から直せる", () => {
  // 初回コピーの「うまく書こうとしなくていい。あとで直せる。」を守る。
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { title: "  歯医者の予約を取る  " });
  assert.equal(Store.getTask(a.id).title, "歯医者の予約を取る");
  // 空文字では消させない（うっかり全消しの事故を防ぐ）
  Store.updateTask(a.id, { title: "   " });
  assert.equal(Store.getTask(a.id).title, "歯医者の予約を取る");
});

test("同じミリ秒に続けて書き捨てても順序が確定する", () => {
  // 時刻はミリ秒までしか無いので、続けて入れると同値になり得る。
  const { Store } = setup();
  const t = seed(Store, 5);
  assert.deepEqual(
    Store.inboxTasks().map((x) => x.id),
    t.map((x) => x.id).reverse()
  );
});
