/* store.js を Node で読み込むための最小のブラウザ模倣。
 *
 * jsdom を入れない。このアプリはビルド不要・依存ゼロで成立しているのに、
 * テストのためだけに node_modules を持ち込むと、その性質が壊れる。
 * store.js が触るのは localStorage と addEventListener だけなので、
 * それだけを用意すれば足りる。
 *
 * vm.createContext は使わない。別レルムになると、そこで作られた配列の
 * Array.prototype がテスト側と異なり、deepStrictEqual が通らなくなる。
 * 代わりに new Function で window / document / localStorage を引数として
 * 渡し、同じレルムのまま実行する。
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = readFileSync(join(ROOT, "store.js"), "utf8");
const load = new Function("window", "document", "localStorage", SRC);

function makeLocalStorage(initial) {
  const map = new Map(initial ? Object.entries(initial) : []);
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

/**
 * 新しい Store を作る。
 * @param {object} [seedStorage] 事前に localStorage へ入れておく内容
 */
export function freshStore(seedStorage) {
  const bags = { window: {}, document: {} };
  const on = (bag) => (type, fn) => ((bag[type] ||= []).push(fn));

  const localStorage = makeLocalStorage(seedStorage);
  const win = { addEventListener: on(bags.window), localStorage };
  const doc = { addEventListener: on(bags.document), hidden: false };

  load(win, doc, localStorage);

  return {
    Store: win.Store,
    localStorage,
    /** 保存済みの生データを読む */
    dump: () => JSON.parse(localStorage.getItem("imakore.v1") || "null"),
    /** 別タブが書き込んだ状況を再現する */
    fireStorage: (key = "imakore.v1") =>
      (bags.window.storage || []).forEach((fn) => fn({ key })),
    /** タブが再表示された状況を再現する */
    fireVisible: () => {
      doc.hidden = false;
      (bags.document.visibilitychange || []).forEach((fn) => fn());
    },
  };
}

/** 別タブが書き換えた状態から開き直す */
export function reopenWith(db) {
  return freshStore({ "imakore.v1": JSON.stringify(db) });
}

/** n件を「あとで」に積む */
export function seed(Store, n) {
  return Array.from({ length: n }, (_, i) => Store.capture(`task ${i}`));
}
