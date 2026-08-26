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

// ------------------------------------------------ 間が空いた後の復帰

test("前日の「今日の3つ」は、開いたときに静かに「あとで」へ戻る", () => {
  // 戻るコストを下げるのが目的。決断を要求しない。
  const h = setup();
  const t = seed(h.Store, 3);
  t.forEach((x) => h.Store.promoteToToday(x.id));

  const db = h.dump();
  db.tasks.forEach((x) => (x.today_key = "2020-01-01")); // 昔に入れた枠
  const s2 = reopenWith(db);

  assert.equal(s2.Store.rolloverStaleToday(), 3);
  assert.deepEqual(s2.Store.freeSlots(), [1, 2, 3]);
  assert.equal(s2.Store.inboxTasks().length, 3);
});

test("戻した直後に自動お蔵入りされない", () => {
  // 何日も放置していたので touched_at は古い。更新しないと、
  // 戻した瞬間に7日ルールで消える。
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.promoteToToday(a.id);

  const db = h.dump();
  db.tasks[0].today_key = "2020-01-01";
  db.tasks[0].touched_at = new Date(Date.now() - 30 * 864e5).toISOString();
  const s2 = reopenWith(db);

  s2.Store.rolloverStaleToday();
  assert.equal(s2.Store.sweepArchive(), 0);
  assert.equal(s2.Store.inboxTasks().length, 1);
});

test("同じ日のうちは戻さない（作業中に消えない）", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.promoteToToday(a.id);
  assert.equal(Store.rolloverStaleToday(), 0);
  assert.equal(Store.todayTasks().length, 1);
});

test("戻ってきたものは「あとで」の先頭に来る", () => {
  /* まだやるなら、その場で拾えるように。
     一度に7件しか見せないので、沈むと畳まれた側に入って見えなくなる。

     枠に入れたのは数日前、その後もどんどん書き捨てている、
     という実際の状況を再現する。戻すタスクは作成日が最も古い。 */
  const h = setup();
  const [target] = seed(h.Store, 1);
  h.Store.promoteToToday(target.id);
  seed(h.Store, 9); // その後に書き捨てたもの

  const db = h.dump();
  const days = (n) => new Date(Date.now() - n * 864e5).toISOString();
  db.tasks.forEach((t, i) => {
    t.created_at = days(10 - i);
    t.touched_at = days(10 - i); // 直近に触ったのは新しく書いたものたち
  });
  const t0 = db.tasks.find((t) => t.id === target.id);
  t0.today_key = "2020-01-01";

  const s2 = reopenWith(db);
  assert.notEqual(s2.Store.inboxTasks()[0], undefined);
  s2.Store.rolloverStaleToday(); // ここで touched_at が今になる

  assert.equal(s2.Store.inboxTasks()[0].id, target.id);
  assert.equal(s2.Store.inboxTasks().length, 10);
  // 7件しか出さないので、先頭に来ていないと畳まれてしまう
  assert.ok(s2.Store.inboxSplit().visible.some((t) => t.id === target.id));
});

// ------------------------------------------------ 「あとで」の表示制限

test("「あとで」は一度に7件までしか見せない", () => {
  // 全部見せると債務台帳になる。Inbox の仕事は出すことで、見返すことではない。
  const { Store } = setup();
  seed(Store, 12);
  const { visible, hidden } = Store.inboxSplit();
  assert.equal(visible.length, 7);
  assert.equal(hidden.length, 5);
  assert.equal(Store.inboxTasks().length, 12); // 消えてはいない
});

test("7件以下なら畳むものは無い", () => {
  const { Store } = setup();
  seed(Store, 3);
  assert.deepEqual(Store.inboxSplit().hidden, []);
});

test("直したものは埋もれない（7件しか出ないため）", () => {
  const h = setup();
  const t = seed(h.Store, 10);
  const db = h.dump();
  const days = (n) => new Date(Date.now() - n * 864e5).toISOString();
  db.tasks.forEach((x, i) => {
    x.created_at = days(10 - i);
    x.touched_at = days(10 - i);
  });

  const s2 = reopenWith(db);
  s2.Store.updateTask(t[0].id, { title: "誤字を直したもの" }); // 一番古いもの
  assert.equal(s2.Store.inboxTasks()[0].id, t[0].id);
  assert.ok(s2.Store.inboxSplit().visible.some((x) => x.id === t[0].id));
});

test("表示されるのは最近さわった7件", () => {
  const h = setup();
  const t = seed(h.Store, 10);
  const db = h.dump();
  const days = (n) => new Date(Date.now() - n * 864e5).toISOString();
  db.tasks.forEach((x, i) => (x.touched_at = days(10 - i)));

  const s2 = reopenWith(db);
  const newest = t.slice(-7).map((x) => x.id).reverse();
  assert.deepEqual(s2.Store.inboxSplit().visible.map((x) => x.id), newest);
});

// -------------------------------------------------------- 累積の可視化

test("累積は率ではなく積み上がった数だけ数える", () => {
  const h = setup();
  const t = seed(h.Store, 4);
  t.forEach((x) => h.Store.completeTask(x.id));
  assert.equal(h.Store.totals().all, 4);
  assert.equal(h.Store.totals().recent, 4);
});

test("14日より前の完了は「最近」に入らないが、累計には残る", () => {
  const h = setup();
  const t = seed(h.Store, 2);
  t.forEach((x) => h.Store.completeTask(x.id));
  const db = h.dump();
  db.tasks[0].completed_at = new Date(Date.now() - 30 * 864e5).toISOString();

  const s2 = reopenWith(db);
  assert.equal(s2.Store.totals().all, 2);
  assert.equal(s2.Store.totals().recent, 1);
});

test("集中中のタスクは、日付をまたいでも枠から抜かない", () => {
  // 深夜4時をまたいで作業していると、手をつけている最中に
  // 足元から枠が抜かれることになる。
  const h = setup();
  const [a, b] = seed(h.Store, 2);
  h.Store.promoteToToday(a.id);
  h.Store.promoteToToday(b.id);
  h.Store.startFocus(a.id);

  const db = h.dump();
  db.tasks.forEach((t) => (t.today_key = t.today_key ? "2020-01-01" : null));
  const s2 = reopenWith(db);

  assert.equal(s2.Store.rolloverStaleToday(), 1); // b だけ戻る
  assert.equal(s2.Store.getTask(a.id).status, "today");
  assert.equal(s2.Store.getTask(b.id).status, "inbox");
  assert.ok(s2.Store.activeSession());
});

// ---------------------------------------------------- 次の一歩（進捗）

test("一歩すすんでも、タスクは完了しない", () => {
  /* ここを分けないと、「アプリを実装する」に「設計案を書く」と書いて
     始め、設計案を書き終えて完了を押した時点で、タスク全体が
     片付いたことになってしまう。 */
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { first_step: "設計案を書く" });
  Store.promoteToToday(a.id);
  Store.startFocus(a.id);

  Store.advanceStep(a.id, "データモデルを決める");

  assert.equal(Store.getTask(a.id).status, "today"); // 終わっていない
  assert.equal(Store.doneToday().length, 0); // 実績を汚さない
  assert.equal(Store.activeSession(), null); // セッションは閉じる
});

test("次の一歩に書き換わる", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { first_step: "設計案を書く" });
  Store.startFocus(a.id);
  Store.advanceStep(a.id, "データモデルを決める");
  assert.equal(Store.getTask(a.id).first_step, "データモデルを決める");
});

test("次の一歩を書かなくてもよい（強制しない）", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { first_step: "設計案を書く" });
  Store.startFocus(a.id);
  Store.advanceStep(a.id, "");
  assert.equal(Store.getTask(a.id).first_step, null);
  assert.equal(Store.stepCount(a.id), 1); // 歩みは残る
});

test("やった一歩が記録される（書き換えても消えない）", () => {
  // 大きなタスクが「ずっと終わらないもの」に見えないようにするため。
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { first_step: "設計案を書く" });

  Store.startFocus(a.id);
  Store.advanceStep(a.id, "データモデルを決める");
  Store.startFocus(a.id);
  Store.advanceStep(a.id, "画面を作る");
  Store.startFocus(a.id);
  Store.advanceStep(a.id, null);

  assert.equal(Store.stepCount(a.id), 3);
  assert.deepEqual(Store.stepsOf(a.id).map((s) => s.step), [
    "画面を作る",
    "データモデルを決める",
    "設計案を書く",
  ]);
});

test("一歩の記録は、そのとき指していた内容が残る", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { first_step: "freeeにログインする" });
  Store.startFocus(a.id);
  Store.advanceStep(a.id, "去年のPDFを探す");
  // 記録されるのは「やったこと」であって「次にやること」ではない
  assert.equal(Store.stepsOf(a.id)[0].step, "freeeにログインする");
});

test("完了で終えた分は歩みに数えない", () => {
  const { Store } = setup();
  const [a] = seed(Store, 1);
  Store.updateTask(a.id, { first_step: "設計案を書く" });
  Store.startFocus(a.id);
  Store.completeTask(a.id);
  assert.equal(Store.stepCount(a.id), 0);
  assert.equal(Store.doneToday().length, 1);
});

test("今日すすんだ歩みを、完了していないタスクぶんも拾える", () => {
  // 予定通りいかなくても「これだけ動いた」を見せる既存方針と一貫させる。
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.updateTask(a.id, { first_step: "設計案を書く" });
  Store.updateTask(b.id, { first_step: "見積を出す" });
  Store.startFocus(a.id);
  Store.advanceStep(a.id, "次");
  Store.startFocus(b.id);
  Store.advanceStep(b.id, "次");

  const today = Store.stepsToday();
  assert.equal(today.length, 2);
  assert.deepEqual(today.map((s) => s.step).sort(), ["見積を出す", "設計案を書く"]);
  assert.ok(today.every((s) => s.task.status !== "done"));
});

test("一歩ぶんの時間も「手を動かした」に含まれる", () => {
  const h = setup();
  const [a] = seed(h.Store, 1);
  h.Store.updateTask(a.id, { first_step: "設計案を書く" });
  h.Store.startFocus(a.id);
  const db = h.dump();
  db.sessions[0].started_at = new Date(Date.now() - 20 * 60000).toISOString();

  const s2 = reopenWith(db);
  s2.Store.advanceStep(a.id, "次");
  const moved = s2.Store.movedSecondsToday();
  assert.ok(moved >= 1180 && moved <= 1220, `moved=${moved}`);
});

// ------------------------------------------------------ 「いま、これ」

test("集中していないときは、枠の若い順が「いま、これ」", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.swapSlot(a.id, 2);
  Store.swapSlot(b.id, 1);
  assert.equal(Store.currentTask().id, b.id); // 枠1
  assert.deepEqual(Store.restOfToday().map((t) => t.id), [a.id]);
});

test("集中中はそのタスクが「いま、これ」", () => {
  // 枠2をやっている最中に、枠1が「いま」に見えるのはおかしい。
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.promoteToToday(a.id); // 枠1
  Store.promoteToToday(b.id); // 枠2
  Store.startFocus(b.id);
  assert.equal(Store.currentTask().id, b.id);
  assert.deepEqual(Store.restOfToday().map((t) => t.id), [a.id]);
});

test("片付けると、次のものが「いま、これ」になる", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.promoteToToday(a.id);
  Store.promoteToToday(b.id);
  Store.completeTask(a.id);
  assert.equal(Store.currentTask().id, b.id);
  assert.deepEqual(Store.restOfToday(), []);
});

test("今日の枠が空なら「いま、これ」は無い", () => {
  const { Store } = setup();
  seed(Store, 2); // 「あとで」に積んだだけ
  assert.equal(Store.currentTask(), null);
  assert.deepEqual(Store.restOfToday(), []);
});

test("枠から降ろしたタスクで集中していても、「いま」にはしない", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.promoteToToday(a.id);
  Store.promoteToToday(b.id);
  Store.startFocus(b.id);
  Store.demoteToInbox(b.id);
  assert.equal(Store.currentTask().id, a.id);
});

test("「いま」を差し替えても、相手は今日の枠から降ろされない", () => {
  /* swapSlot は「その枠に入れる」なので住人を「あとで」へ追い出す。
     位置の交換にそれを使うと、相手が今日から消える。 */
  const { Store } = setup();
  const [a, b, c] = seed(Store, 3);
  [a, b, c].forEach((t) => Store.promoteToToday(t.id));
  assert.equal(Store.currentTask().id, a.id);

  Store.exchangeSlots(c.id, a.id);

  assert.equal(Store.currentTask().id, c.id);
  assert.equal(Store.todayTasks().length, 3); // 誰も降ろされていない
  assert.equal(Store.getTask(a.id).status, "today");
  assert.equal(Store.getTask(a.id).slot_order, 3); // 位置が入れ替わった
  assert.equal(Store.getTask(c.id).slot_order, 1);
  assert.equal(Store.inboxTasks().length, 0);
});

test("今日の枠にないものとは交換しない", () => {
  const { Store } = setup();
  const [a, b] = seed(Store, 2);
  Store.promoteToToday(a.id);
  assert.equal(Store.exchangeSlots(b.id, a.id), null);
  assert.equal(Store.getTask(a.id).slot_order, 1);
});
