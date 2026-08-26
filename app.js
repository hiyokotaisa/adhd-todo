/* 描画と操作。
 *
 * 状態は一切持たない。真実は Store（localStorage）にあり、
 * ここは「読んで描く」「入力を Store に渡す」だけを行う。
 * 画面の更新は render() で #board を作り直す一本道にしてある。
 */

(function () {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );

  // ---------------------------------------------------------------- 表示整形

  function jpDuration(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    if (sec < 60) return sec + "秒";
    const m = Math.floor(sec / 60);
    if (m < 60) return m + "分";
    return Math.floor(m / 60) + "時間" + (m % 60) + "分";
  }

  const mmss = (t) => {
    const s = Math.max(0, Math.floor(t));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  };

  // ---------------------------------------------------------------- 描画

  let selectedId = null;
  const completing = new Set(); // 完了アニメーション中のタスク（二重発火よけ）
  let lastDoneCount = null;
  let atticOpen = false;
  let pendingStep = null; // 一歩終えて、次の一歩を聞いている最中
  let primaryIsAdvance = false; // Space がどちらに割り当たっているか
  let foldedOpen = false;

  /* pathLength="1" にしておくと、線の長さに依らず dashoffset 1→0 で
     「チェックが描かれる」アニメーションを書ける。 */
  const CHECK_SVG =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path pathLength="1" d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  /* 見出しのアイコン。3つが一目で別物と分かる形にする
     （丸 / 線 / 四角）。細部は 14px では潰れるので持たせない。 */
  const icon = (body) =>
    '<svg class="section-icon" viewBox="0 0 24 24" aria-hidden="true">' +
    body +
    "</svg>";
  const ICON = {
    // 狙いを定める = 今日引き受けた3つ
    today: icon('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>'),
    // ただの一覧 = まだ引き受けていないもの。
    // 線の間隔は詰めない。詰めると小さい表示で潰れて「＝」に見える。
    later: icon('<path d="M4.5 6h15M4.5 12h15M4.5 18h9"/>'),
    // 箱に入ったチェック = 片付いたもの
    done: icon(
      '<path d="M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9"/>' +
        '<path d="M8.5 11.5l3.5 3.5L21 6.5"/>'
    ),
  };

  function slotHtml(task, i, session, isLead) {
    if (!task) {
      return `<button type="button" class="slot is-empty ${isLead ? "is-lead" : ""}"
        data-slot="${i}">
        <span class="slot-num">${i}</span>
        <span class="check-spacer" aria-hidden="true"></span>
        <span class="slot-empty-hint">＋ 今日やることを1つ</span>
      </button>`;
    }
    const isActive = session && session.task_id === task.id;
    const secs = Store.focusSeconds(task);
    const steps = Store.stepCount(task.id);
    /* 何歩すすんだかを出す。大きなタスクは1回では終わらないので、
       完了だけを見せていると「ずっと終わらないもの」になってしまう。 */
    const progress = steps
      ? `<span class="chip chip-step">${steps}歩</span>`
      : secs
      ? `<span class="chip">${esc(jpDuration(secs))}</span>`
      : "";
    const side = isActive
      ? `${steps ? `<span class="chip chip-step">${steps}歩</span>` : ""}<span class="chip chip-now">いま</span>`
      : progress +
        `<button class="act act-start" data-start="${task.id}">はじめる</button>`;

    return `<div class="slot ${isActive ? "is-active" : ""} ${
      isLead ? "is-lead" : ""
    }" data-task-id="${task.id}">
      <span class="slot-num">${i}</span>
      <button class="check" aria-label="できた" data-done="${task.id}">${CHECK_SVG}</button>
      <div class="slot-body">
        <input class="slot-title title-input" type="text" data-title="${task.id}"
               value="${esc(task.title)}" autocomplete="off" spellcheck="false"
               aria-label="タスク名">
        <div class="slot-step-row ${task.first_step ? "" : "is-blank"}">
          <span class="slot-step-arrow" aria-hidden="true">→</span>
          <input class="slot-step-input" type="text" data-step="${task.id}"
                 value="${esc(task.first_step || "")}"
                 placeholder="${steps ? "つぎは何に触る？" : "まず何に触る？"}"
                 autocomplete="off" spellcheck="false">
        </div>
      </div>
      <div class="slot-side">
        ${side}
        <button class="act act-quiet" data-inbox="${task.id}">あとで</button>
        <button class="act act-quiet" data-drop="${task.id}">やめる</button>
      </div>
    </div>`;
  }

  function render() {
    // 前回の「今日の3つ」を静かに「あとで」へ戻す。
    // 戻ってきたときに決断を1つも要求しないためのもの。
    const returned = Store.rolloverStaleToday();
    Store.sweepArchive();
    const slots = Store.todaySlots();
    const inboxAll = Store.inboxTasks();
    const { visible: inbox, hidden: folded } = Store.inboxSplit();
    const done = Store.doneToday();
    const moved = Store.movedSecondsToday();
    const archived = Store.archivedCount();
    const session = Store.activeSession();
    const hasToday = slots.some(Boolean);
    const current = Store.currentTask();
    const rest = Store.restOfToday();
    const free = Store.freeSlots();
    // 一度も使っていない状態は「片付いた」ではなく「これから」として扱う。
    const firstRun = !hasToday && !inboxAll.length && !done.length;

    if (selectedId !== null && !inbox.some((t) => t.id === selectedId)) selectedId = null;
    if (selectedId === null && inbox.length) selectedId = inbox[0].id;

    const inboxHtml = inbox.length
      ? inbox
          .map(
            (t) => `<div class="item ${t.id === selectedId ? "is-selected" : ""}"
                 data-task-id="${t.id}" tabindex="-1">
            <span class="item-rail" aria-hidden="true"></span>
            <button class="check" aria-label="できた" data-done="${t.id}">${CHECK_SVG}</button>
            <input class="item-title title-input" type="text" data-title="${t.id}"
                   value="${esc(t.title)}" autocomplete="off" spellcheck="false"
                   aria-label="タスク名">
            <button class="act" data-today="${t.id}">今日やる</button>
            <button class="act act-quiet" data-drop="${t.id}">やめる</button>
          </div>`
          )
          .join("")
      : `<div class="empty">${
          firstRun
            ? "まず、いま気になっていることを1つ。<br>うまく書こうとしなくていい。あとで直せる。"
            : "頭の中、空っぽ。いいね。"
        }</div>`;

    const steps = Store.stepsToday();
    const hasDone = done.length > 0 || moved > 0 || steps.length > 0;
    const doneHtml = hasDone
        ? `<div class="done-summary">${
            [
              done.length ? done.length + "件 かたづけた" : "",
              steps.length ? steps.length + "歩 すすんだ" : "",
              moved ? jpDuration(moved) + " 手を動かした" : "",
            ]
              .filter(Boolean)
              .join(" ・ ")
          }</div>
          <ul class="done-list">${done
            .map(
              (t) =>
                `<li><span class="done-check">✓</span><span>${esc(t.title)}</span></li>`
            )
            .join("")}${
            /* 完了していないタスクの前進も並べる。
               予定どおりいかなくても「これだけ動いた」を見せる方針と一貫させる。 */
            steps
              .map(
                (s) =>
                  `<li class="done-step"><span class="done-arrow">→</span><span>${esc(
                    s.step
                  )}<span class="done-of">（${esc(s.task.title)}）</span></span></li>`
              )
              .join("")
          }</ul>`
      : "";

    $("#board").innerHTML = `
      <section class="section">
        <h2 class="section-title">${ICON.today}<span>いま、これ</span></h2>
        ${
          current
            ? slotHtml(current, current.slot_order, session, true)
            : slotHtml(null, Store.freeSlots()[0] || 1, session, true)
        }
        ${
          /* 残りは「まだある」という事実だけ伝える。要求はしない。
             3枠は待ち行列ではなく、その日の総量に蓋をするためのもの。
             蓋は残したまま、いま向き合うのは1つだけにする。 */
          rest.length
            ? `<div class="rest">
                 <span class="rest-label">今日はあと${rest.length}つ</span>
                 ${rest
                   .map(
                     (t) => `<button class="rest-item" data-now="${t.id}">
                       ${esc(t.title)}
                     </button>`
                   )
                   .join("")}
               </div>`
            : ""
        }
        ${
          /* 空き枠は「あと何個入れられるか」だけを、控えめに出す。 */
          hasToday && free.length
            ? `<button type="button" class="slot is-empty add-more" data-slot="${free[0]}">
                 <span class="slot-num">${free[0]}</span>
                 <span class="check-spacer" aria-hidden="true"></span>
                 <span class="slot-empty-hint">＋ 今日はあと${free.length}つ入れられる</span>
               </button>`
            : ""
        }
        <div class="actions">
          <button class="btn btn-primary" id="start-btn">
            ${session ? "もどる" : hasToday ? "はじめる" : "1つ書いてみる"}
            <span class="kbd">f</span>
          </button>
          ${
            /* 選ぶ対象が無いときは出さない。押せないボタンは
               「まだ何もできない」としか伝えない。 */
            hasToday
              ? '<button class="btn" id="roulette-btn">迷ったら任せる <span class="kbd">r</span></button>'
              : ""
          }
        </div>
        <div id="swap-zone"></div>
      </section>

      <section class="section">
        <h2 class="section-title">${ICON.later}<span>あとで</span></h2>
        <div class="inbox" id="inbox-list">
          ${inboxHtml}
          ${
            folded.length
              ? foldedOpen
                ? folded
                    .map(
                      (t) => `<div class="item is-folded" data-task-id="${t.id}" tabindex="-1">
                        <span class="item-rail" aria-hidden="true"></span>
                        <button class="check" aria-label="できた" data-done="${t.id}">${CHECK_SVG}</button>
                        <input class="item-title title-input" type="text" data-title="${t.id}"
                               value="${esc(t.title)}" autocomplete="off" spellcheck="false"
                               aria-label="タスク名">
                        <button class="act" data-today="${t.id}">今日やる</button>
                        <button class="act act-quiet" data-drop="${t.id}">やめる</button>
                      </div>`
                    )
                    .join("") +
                  '<button type="button" class="item-more" id="fold-toggle">閉じる</button>'
                : /* 件数は出さない。溜まった数を突きつけないため。 */
                  '<button type="button" class="item-more" id="fold-toggle">前に書いたもの</button>'
              : ""
          }
          <button type="button" class="item-add" id="add-inbox">
            <span>＋ 思いついたことを書き捨てる</span>
            <span class="kbd">Alt+N</span>
          </button>
        </div>
      </section>

      ${
        hasDone
          ? `<section class="section">
        <h2 class="section-title">${ICON.done}<span>今日やったこと</span>${
              done.length
                ? `<span class="count-badge" id="done-count">${done.length}</span>`
                : ""
            }</h2>
        ${doneHtml}
      </section>`
          : ""
      }

      ${
        (() => {
          /* 戻ってくる理由を作る。ただし率にも目標にもしない。
             「1日◯個」にした瞬間、届かない日が失敗になる。 */
          const tot = Store.totals();
          if (tot.all < 3) return ""; // 少ないうちは出さない（かえって寂しい）
          return `<section class="section totals">
            <div class="totals-line">
              これまでに <strong>${tot.all}</strong> 個かたづけた${
                tot.seconds >= 600
                  ? `・<strong>${jpDuration(tot.seconds)}</strong> 手を動かした`
                  : ""
              }
            </div>
            ${
              tot.recent
                ? `<div class="totals-sub">この2週間で ${tot.recent} 個</div>`
                : ""
            }
          </section>`;
        })()
      }

      ${
        archived
          ? `<section class="section attic">
        <button type="button" class="attic-toggle" id="attic-toggle">
          お蔵入り <span class="attic-count">${archived}</span>
        </button>
        <div class="attic-list" id="attic-list" ${atticOpen ? "" : "hidden"}>
          ${Store.archivedTasks()
            .map(
              (t) => `<div class="item">
                <span class="item-rail" aria-hidden="true"></span>
                <div class="item-title item-title-static">${esc(t.title)}</div>
                <button class="act" data-restore="${t.id}">戻す</button>
              </div>`
            )
            .join("")}
        </div>
      </section>`
          : ""
      }`;

    const d = new Date();
    /* その日の実績は画面外に行きやすいので、日付の隣にも出す。
       溜まった数ではなく片付けた数なので、ここは見せてよい。 */
    $("#today-date").innerHTML =
      (done.length ? `<span class="topbar-done">✓${done.length}</span>` : "") +
      `${d.getMonth() + 1}/${d.getDate()}`;

    /* 「あとで」の件数は出さないが、片付けた数は出す。
       溜まった数を突きつけるのは害だが、増えた数を見せるのは報酬になる。 */
    const badge = $("#done-count");
    if (badge && lastDoneCount !== null && done.length > lastDoneCount) {
      badge.classList.add("is-bumped");
      setTimeout(() => badge.classList.remove("is-bumped"), 500);
    }
    lastDoneCount = done.length;

    /* 枠が戻されたことだけ伝える。空いた日数は数えないし、出さない。
       「3日ぶりです」は事実だが、責めとして届く。 */
    if (returned && !firstRun) {
      toast("おかえり。今日のぶんを選び直そう。", 4000);
    }
  }

  // ------------------------------------------------------------ 3枠が満杯

  function showSwapPrompt(task, occupants) {
    $("#swap-zone").innerHTML = `<div class="swap">
      <div class="swap-q">今日はもう3つ埋まっています。</div>
      <div class="swap-note">「${esc(task.title)}」を入れるなら、どれと入れ替えますか？</div>
      <div class="swap-options">
        ${occupants
          .map(
            (o) =>
              `<button data-swap="${task.id}" data-slot="${o.slot_order}">${
                o.slot_order
              }. ${esc(o.title)} と入れ替える</button>`
          )
          .join("")}
        <button class="btn-ghost" data-swap-cancel style="margin-top:4px">やっぱりやめる</button>
      </div>
    </div>`;
  }

  function promote(id, slot) {
    const r = slot ? Store.swapSlot(id, slot) : Store.promoteToToday(id);
    if (r && r.slotFull) {
      // 行き止まりのエラーにせず「どれと入れ替える？」を返す
      showSwapPrompt(Store.getTask(id), r.occupants);
      return;
    }
    render();
    // 「引き受けた」瞬間が分かるように、入った枠を光らせる
    IK.playCommit();
    IK.flash(document.querySelector('.slot[data-task-id="' + id + '"]'), "accent");
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const reduced = () =>
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* 完了は「消えた」ではなく「片付けた」と感じさせたい。
     再描画で行が突然消えると手応えが残らないので、
     チェックが描かれる → 行が畳まれる、を見せてから作り直す。 */
  async function complete(id, originEl) {
    const task = Store.getTask(id);
    if (!task || completing.has(id)) return;
    completing.add(id);
    const wasToday = task.status === "today";

    const row = originEl && originEl.closest ? originEl.closest(".slot, .item") : null;
    const check = row ? row.querySelector(".check") : null;

    if (check) check.classList.add("is-checking");
    IK.celebrate(check || originEl, "task");

    if (row && !reduced()) {
      await sleep(240);
      row.classList.add("is-clearing");
      await sleep(240);
    } else {
      await sleep(120);
    }

    Store.completeTask(id);
    completing.delete(id);

    // 今日の枠が空になった。このアプリの勝ち条件なので、ここだけ別格にする。
    if (Store.claimDayCelebration(wasToday)) {
      render();
      dayCleared();
      return;
    }
    render();
  }

  function dayCleared() {
    IK.celebrate(null, "day");
    const banner = $("#day-cleared");
    if (!banner) return;
    banner.hidden = false;
    setTimeout(() => (banner.hidden = true), 5200);
  }

  // ------------------------------------------------------------ キャプチャ

  const isFocusView = () => !$("#focus-view").hidden;
  const isStepPrompt = () => !$("#next-step-overlay").hidden;
  let captureSlot = null;

  function openCapture(slot) {
    const o = $("#capture-overlay");
    if (!o.hidden) return;
    captureSlot = slot || null;
    const input = $("#capture-input");
    // どこに入るのかを、書き始める前に一言で伝える
    input.placeholder = slot ? "今日やること" : "いま思いついたこと";
    o.hidden = false;
    input.value = "";
    input.focus();
  }

  function closeCapture() {
    $("#capture-overlay").hidden = true;
    $("#capture-input").blur();
  }

  $("#capture-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const title = $("#capture-input").value;
    const inFocus = isFocusView();
    const slot = captureSlot;
    const t = Store.capture(title, captureSlot);
    closeCapture();
    if (!t) return;

    // 頭から出せたこと自体を毎回ほめる。最も強化したい行動なので。
    // ただし1日に何十回も鳴るため、音も粒子も最小の段階に留める。
    IK.celebrate(null, "small");

    // 集中中の書き捨ては「脱線」として記録し、画面は再描画しない。
    // タイマーを止めないことが最優先。
    if (inFocus) {
      Store.noteDistraction();
      toast("逃がした。集中に戻ろう。");
      return;
    }
    render();
    // 入ったものがどれか分かるよう、その行を一瞬光らせる
    IK.flash(
      slot
        ? document.querySelector('.slot[data-task-id="' + t.id + '"]')
        : document.querySelector('#inbox-list .item[data-task-id="' + t.id + '"]'),
      "accent"
    );
    toast(slot ? "今日の" + slot + "番に入れた" : "あとで、に入れた");
  });

  // ---------------------------------------------------------------- トースト

  let toastTimer = null;
  function toast(msg, ms) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), ms || 1800);
  }

  // ------------------------------------------------------------ フォーカス

  let timerId = null;
  let chimed = false;

  function enterFocus(taskId, seconds) {
    const s = Store.startFocus(taskId, seconds);
    if (!s) return;
    chimed = s.planned_seconds === null;
    const view = $("#focus-view");
    view.hidden = false;
    // 瞬間的に差し替えるとモード変化に気づけない。一拍かけて「入る」。
    view.classList.remove("is-entering");
    void view.offsetWidth;
    view.classList.add("is-entering");
    document.body.classList.add("focus-body");
    paintFocus();
    clearInterval(timerId);
    timerId = setInterval(tick, 250);
    tick();
  }

  function paintFocus() {
    const s = Store.activeSession();
    if (!s) return;
    const t = Store.getTask(s.task_id);
    const step = $("#focus-step");
    const title = $("#focus-title");
    // first_step があればそれを主役にする。無ければタイトルが主役。
    if (t.first_step) {
      step.textContent = t.first_step;
      step.hidden = false;
      title.textContent = t.title;
      title.classList.remove("is-lead");
    } else {
      step.hidden = true;
      title.textContent = t.title;
      title.classList.add("is-lead");
    }
    $("#still-note").textContent =
      Math.round((s.planned_seconds || Store.DEFAULT_FOCUS_SECONDS) / 60) +
      "分やった。それで十分えらい。";

    /* 出口は2つとも必ず出す。
     *
     * 以前は「次の一歩」が空だと『一歩すすんだ』を隠していたが、
     * 次の一歩を書かずに閉じた瞬間にボタンが消え、以後は完了しか
     * 出てこなくなる。使う側からは「同じ挙動になった」「書き換えが
     * 効いていない」としか見えない。状態でボタンが消えるのが間違い。
     *
     * 消さずに、どちらが Space かをボタンに書く。
     * 既定は非破壊のほう（完了には取り消しが無い）に寄せる。 */
    primaryIsAdvance = !!t.first_step || Store.stepCount(t.id) > 0;
    $("#k-step").textContent = primaryIsAdvance ? "Space" : "D";
    $("#k-done").textContent = primaryIsAdvance ? "D" : "Space";
    $("#k-done").nextSibling.textContent = primaryIsAdvance
      ? " これで終わり"
      : " できた";
    $("#focus-advance").classList.toggle("is-primary", primaryIsAdvance);
    $("#focus-done").classList.toggle("is-primary", !primaryIsAdvance);
  }

  function tick() {
    const s = Store.activeSession();
    if (!s) return exitFocus(false);
    const el = Store.elapsed(s);
    let label;
    if (s.planned_seconds === null) {
      label = mmss(el); // 延長後はカウントアップ。もう急かさない
      $("#focus-timer").classList.add("is-overtime");
    } else {
      const remain = s.planned_seconds - el;
      label = mmss(Math.max(0, remain));
      if (remain <= 0 && !chimed) {
        chimed = true;
        IK.playChime();
        $("#still-going").hidden = false;
      }
    }
    $("#focus-timer").textContent = label;
    // 他タブに脱線しても、タブ一覧を見た瞬間に引き戻されるように
    document.title = label + " · " + Store.getTask(s.task_id).title;
  }

  function exitFocus(stop) {
    if (stop) Store.stopFocus("paused");
    clearInterval(timerId);
    timerId = null;
    $("#focus-view").hidden = true;
    $("#still-going").hidden = true;
    $("#focus-timer").classList.remove("is-overtime");
    document.body.classList.remove("focus-body");
    document.title = "いま、これ — ADHDのためのタスク管理";
    render();
  }

  /* 一歩すすんだ。タスクは完了させない。
     一歩終えたこの瞬間が、次の一歩をいちばん明確に言える瞬間なので、
     ここで1行だけ聞く。書かなくてもよい。 */
  function focusAdvance() {
    const s = Store.activeSession();
    if (!s) return;
    const task = Store.getTask(s.task_id);
    const did = task.first_step;

    clearInterval(timerId);
    // 完了より軽い演出にする。段階を潰さないため。
    IK.celebrate($("#focus-timer"), "task");
    pendingStep = { taskId: task.id, did: did };

    /* 何を指していたか分からない場合は「◯◯ をやった」と言えないので、
       その行は出さない。歩数にも数えない（言っていないことは記録しない）。
       完了に化けさせるのは間違い。押した人は終わりだと言っていない。 */
    $("#next-step-head").hidden = !did;
    $("#next-step-did").textContent = did || "";
    $("#next-step-input").value = "";
    $("#next-step-overlay").hidden = false;
    $("#next-step-input").focus();
  }

  function finishAdvance(nextStep) {
    if (!pendingStep) return;
    Store.advanceStep(pendingStep.taskId, nextStep);
    pendingStep = null;
    $("#next-step-overlay").hidden = true;
    exitFocus(false);
    toast("一歩すすんだ。ここでやめてもいい。", 3000);
  }

  function focusComplete() {
    const s = Store.activeSession();
    if (!s) return;
    Store.completeTask(s.task_id);
    clearInterval(timerId);

    // フォーカス中のタスクは必ず今日の枠にいる
    const cleared = Store.claimDayCelebration(true);
    IK.celebrate($("#focus-timer"), cleared ? "day" : "task");
    $("#focus-root").classList.add("is-done");

    // 演出を見せてから戻る。ここを詰めると達成感が消える。
    setTimeout(() => {
      $("#focus-root").classList.remove("is-done");
      exitFocus(false);
      if (cleared) dayCleared();
    }, cleared ? 1500 : 800);
  }

  function focusNext() {
    const s = Store.activeSession();
    const n = Store.nextTodayTask(s ? s.task_id : null);
    if (!n) return exitFocus(true);
    Store.startFocus(n.id);
    chimed = false;
    $("#still-going").hidden = true;
    $("#focus-timer").classList.remove("is-overtime");
    paintFocus();
    tick();
  }

  function extend() {
    Store.extendFocus();
    IK.playExtend();
    $("#still-going").hidden = true;
    $("#focus-timer").classList.add("is-overtime");
    tick();
  }

  $("#focus-advance").addEventListener("click", focusAdvance);
  $("#focus-done").addEventListener("click", focusComplete);
  $("#next-step-form").addEventListener("submit", (e) => {
    e.preventDefault();
    finishAdvance($("#next-step-input").value);
  });
  $("#focus-next").addEventListener("click", focusNext);
  $("#focus-exit").addEventListener("click", () => exitFocus(true));
  $("#focus-capture").addEventListener("click", () => openCapture());
  $("#still-yes").addEventListener("click", extend);
  $("#still-no").addEventListener("click", () => exitFocus(true));

  // ------------------------------------------------------------ ルーレット

  function doRoulette() {
    const t = Store.roulette();
    if (!t) return;
    toast("これ、いこう →  " + t.title, 1200);
    const go = () => enterFocus(t.id);
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? go()
      : setTimeout(go, 900);
  }

  // ------------------------------------------------------------ クリック

  document.addEventListener("click", (e) => {
    const el = e.target;
    if (!el.closest) return;
    if (el.id === "next-step-overlay") return finishAdvance("");
    if (el.id === "capture-overlay") return closeCapture();
    if (el.id === "help-overlay") return ($("#help-overlay").hidden = true);

    const hit = (attr) => {
      const b = el.closest("[data-" + attr + "]");
      return b ? b.getAttribute("data-" + attr) : null;
    };

    const done = hit("done");
    if (done) return complete(Number(done), el.closest("[data-done]"));
    const today = hit("today");
    if (today) return promote(Number(today));
    const inbox = hit("inbox");
    if (inbox) return (Store.demoteToInbox(Number(inbox)), render());
    const now = hit("now");
    if (now) {
      /* 「いま」を差し替える。枠を入れ替えるだけで、降格も削除もしない。 */
      const target = Store.getTask(Number(now));
      const cur = Store.currentTask();
      if (target && cur && target.id !== cur.id) {
        // 位置を交換するだけ。どちらも今日の枠から降ろさない。
        Store.exchangeSlots(target.id, cur.id);
        render();
        IK.playCommit();
        IK.flash(document.querySelector(".slot.is-lead"), "accent");
      }
      return;
    }
    const restore = hit("restore");
    if (restore) {
      Store.restoreTask(Number(restore));
      render();
      return toast("「あとで」に戻した");
    }
    if (el.closest("#attic-toggle")) {
      atticOpen = !atticOpen;
      return render();
    }
    if (el.closest("#fold-toggle")) {
      foldedOpen = !foldedOpen;
      return render();
    }
    const drop = hit("drop");
    if (drop) {
      // 完了扱いにしない。実績を汚さずに降ろすための道。
      Store.dropTask(Number(drop));
      render();
      return toast("お蔵入りにした。あとで戻せる。");
    }
    const start = hit("start");
    if (start) return enterFocus(Number(start));
    const swap = hit("swap");
    if (swap) return promote(Number(swap), Number(hit("slot")));
    if (el.closest("[data-swap-cancel]")) return ($("#swap-zone").innerHTML = "");

    // 空き枠をクリック → その枠に直接書き込む
    const empty = el.closest(".slot.is-empty");
    if (empty) return openCapture(Number(empty.dataset.slot));
    if (el.closest("#add-inbox")) return openCapture();
    if (el.closest("#roulette-btn")) return doRoulette();
    if (el.closest("#start-btn")) {
      const s = Store.activeSession();
      const t = s ? Store.getTask(s.task_id) : Store.nextTodayTask(null);
      // 今日が空でも行き止まりにしない。書くところへ連れて行く。
      if (t) enterFocus(t.id);
      else openCapture(1);
      return;
    }
    if (el.closest("#show-help")) return ($("#help-overlay").hidden = false);
    if (el.closest("#toggle-sound"))
      return toast(IK.toggleSound() ? "完了音 オン" : "完了音 オフ");
    if (el.closest("#reset-all")) {
      if (confirm("このブラウザに保存されている内容を全部消します。よろしいですか？")) {
        Store.reset();
        render();
        toast("消しました");
      }
      return;
    }

    const item = el.closest("#inbox-list .item[data-task-id]");
    if (item) {
      selectedId = Number(item.dataset.taskId);
      paintSelection();
    }
  });

  // その場編集の保存。タスク名も「まず何に触る？」も同じ扱いにする。
  document.addEventListener("change", (e) => {
    const el = e.target;
    if (!el.getAttribute) return;
    const step = el.getAttribute("data-step");
    if (step) {
      Store.updateTask(Number(step), { first_step: el.value });
      return render();
    }
    const title = el.getAttribute("data-title");
    if (title) {
      const before = Store.getTask(Number(title));
      Store.updateTask(Number(title), { title: el.value });
      const after = Store.getTask(Number(title));
      // 空にしようとした場合は元に戻す（うっかり全消しの事故を防ぐ）
      if (el.value.trim() !== after.title) el.value = after.title;
      if (before && before.title !== after.title) IK.playCapture();
      render();
    }
  });

  // ---------------------------------------------------------------- キー

  const typing = () => {
    const el = document.activeElement;
    return (
      el &&
      (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)
    );
  };

  /* 選択の見た目だけを塗り替える。
     ハイライトを動かすために #board を作り直すと、編集中の入力欄が
     消えて focus が飛ぶ。描画コストの問題ではなく、操作が壊れる。 */
  function paintSelection() {
    document.querySelectorAll("#inbox-list .item[data-task-id]").forEach((el) => {
      el.classList.toggle(
        "is-selected",
        Number(el.dataset.taskId) === selectedId
      );
    });
  }

  function moveSelection(delta) {
    const list = Store.inboxTasks();
    if (!list.length) return;
    const ids = list.map((t) => t.id);
    let i = ids.indexOf(selectedId);
    i = i === -1 ? (delta > 0 ? 0 : ids.length - 1) : i + delta;
    selectedId = ids[Math.max(0, Math.min(ids.length - 1, i))];
    paintSelection();
    const el = document.querySelector(
      '#inbox-list .item[data-task-id="' + selectedId + '"]'
    );
    if (el) el.scrollIntoView({ block: "nearest" });
  }

  /* 押されたキーの判定。
   *
   * e.key だけで見てはいけない。日本語IMEが入力モードのとき、
   * e.key は "Process"、keyCode は 229 になり、d / n / j / k / t / x / f / r
   * の一文字ショートカットが**全部死ぬ**。日本語環境では既定でこの状態。
   * e.code は物理キーなのでIMEの影響を受けないため、両方で見る。 */
  const pressed = (e, letter) =>
    e.key === letter ||
    e.key === letter.toUpperCase() ||
    e.code === "Key" + letter.toUpperCase();
  const pressedDigit = (e, n) => e.key === String(n) || e.code === "Digit" + n;

  document.addEventListener("keydown", (e) => {
    const captureOpen = !$("#capture-overlay").hidden;
    const helpOpen = !$("#help-overlay").hidden;

    // Alt+N はどんな状況でも通す。これが本アプリの生命線。
    // Ctrl+Space は日本語IMEのON/OFFと衝突するので使わない。
    if (e.altKey && pressed(e, "n")) {
      e.preventDefault();
      return openCapture();
    }

    const stepOpen = !$("#next-step-overlay").hidden;
    if (e.key === "Escape") {
      if (stepOpen) return (e.preventDefault(), finishAdvance(""));
      if (captureOpen) return (e.preventDefault(), closeCapture());
      if (helpOpen) return (e.preventDefault(), ($("#help-overlay").hidden = true));
    }
    if (captureOpen || helpOpen || stepOpen) return;

    // その場編集は Enter で確定して抜ける（change が発火する）
    if (e.key === "Enter" && !e.isComposing) {
      const el = document.activeElement;
      if (
        el &&
        el.classList &&
        (el.classList.contains("slot-step-input") ||
          el.classList.contains("title-input"))
      ) {
        e.preventDefault();
        return el.blur();
      }
    }
    /* 変換中の打鍵を横取りしないのは、入力欄にいるときだけでよい。
       入力欄の外まで一律に弾くと、IMEをONにしている人は
       ショートカットを1つも使えなくなる。 */
    if (typing()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (isFocusView()) {
      // 「まだいける？」が出ている間は Enter が既定＝続ける。
      // 止まる方をわざわざ選ばせない。
      if (!$("#still-going").hidden && e.key === "Enter") return (e.preventDefault(), extend());
      if (e.key === " " || e.code === "Space") {
        e.preventDefault();
        // Space は常に「主」のほうへ。どちらが主かはボタンに書いてある。
        return primaryIsAdvance ? focusAdvance() : focusComplete();
      }
      if (pressed(e, "d")) {
        e.preventDefault();
        return primaryIsAdvance ? focusComplete() : focusAdvance();
      }
      if (e.key === "ArrowRight" || e.code === "ArrowRight")
        return (e.preventDefault(), focusNext());
      if (e.key === "Escape") return (e.preventDefault(), exitFocus(true));
      return;
    }

    if (e.key === "?" || (e.shiftKey && e.code === "Slash")) {
      e.preventDefault();
      return ($("#help-overlay").hidden = false);
    }
    for (const n of [1, 2, 3]) {
      if (pressedDigit(e, n)) {
        e.preventDefault();
        if (selectedId !== null) promote(selectedId, n);
        return;
      }
    }
    if (pressed(e, "n")) return (e.preventDefault(), openCapture());
    if (pressed(e, "j")) return (e.preventDefault(), moveSelection(1));
    if (pressed(e, "k")) return (e.preventDefault(), moveSelection(-1));
    if (pressed(e, "t")) {
      e.preventDefault();
      if (selectedId !== null) promote(selectedId);
      return;
    }
    if (pressed(e, "x")) {
      e.preventDefault();
      if (selectedId !== null) {
        complete(
          selectedId,
          document.querySelector(
            '#inbox-list .item[data-task-id="' + selectedId + '"] .check'
          )
        );
      }
      return;
    }
    if (pressed(e, "f")) {
      e.preventDefault();
      const s = Store.activeSession();
      const t = s ? Store.getTask(s.task_id) : Store.nextTodayTask(null);
      return t ? enterFocus(t.id) : openCapture(1);
    }
    if (pressed(e, "r")) return (e.preventDefault(), doRoulette());
  });

  // スリープ復帰やタブ復帰で表示を合わせ直す
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && isFocusView()) tick();
  });

  /* 別タブでの変更を取り込む。集中中は画面を作り直さず、
     タイマーだけ合わせる（描画し直すと集中が途切れる）。 */
  Store.onExternalChange(() => {
    if (isFocusView()) {
      if (!Store.activeSession()) exitFocus(false);
      else (paintFocus(), tick());
    } else {
      render();
    }
  });

  // ------------------------------------------------------------ Service Worker

  /* オフラインでも一瞬で開くようにする。書き捨てを待たせないため。
     GitHub Pages はサブパスに置かれるので、登録も相対パスで行う。 */
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    window.addEventListener("load", () => {
      /* updateViaCache:'none' を付けないと、GitHub Pages が返す
         max-age=600 のせいで更新の検知が最大10分遅れる。 */
      navigator.serviceWorker
        .register("./sw.js", { updateViaCache: "none" })
        .then((reg) => {
        reg.addEventListener("updatefound", () => {
          const sw = reg.installing;
          if (!sw) return;
          sw.addEventListener("statechange", () => {
            // 既に動いている版があるところに新しい版が入った＝更新
            if (sw.state === "installed" && navigator.serviceWorker.controller) {
              toast("新しい版があります。開き直すと切り替わります。", 6000);
              /* トーストは消える。見逃しても後から分かるように、
                 バージョン行にも残しておく。 */
              const el = $("#app-version");
              if (el) {
                el.classList.add("is-stale");
                el.textContent =
                  (self.APP_VERSION ? "v" + self.APP_VERSION : "") +
                  " — 新しい版があります（開き直すと切り替わります）";
              }
            }
          });
        });
      }).catch(() => {
        /* 登録に失敗しても本体は動く。オフラインで開けないだけ。 */
      });
    });

    // インストール可能なら、その場で案内する（うるさくしない）
    window.addEventListener("beforeinstallprompt", () => {
      const el = $("#install-note");
      if (el) el.hidden = false;
    });
  }

  /* バージョンを出す。
     Service Worker がキャッシュから先に画面を出す作りなので、
     「更新したのに古いまま」が起こり得る。どの版を見ているかを
     本人が確認できないと、不具合の報告も切り分けもできない。 */
  (function showVersion() {
    const el = $("#app-version");
    if (el) el.textContent = self.APP_VERSION ? "v" + self.APP_VERSION : "";
    if (!("serviceWorker" in navigator)) return;
    // 実際にオフラインで開ける状態かどうかも、ここで分かるようにする
    navigator.serviceWorker.ready.then(() => {
      const o = $("#offline-ready");
      if (o && navigator.serviceWorker.controller) o.hidden = false;
    });
  })();

  render();
})();
