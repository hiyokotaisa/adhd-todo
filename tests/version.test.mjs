/* バージョンの出所が1つに保たれていることを検証する。
 *
 * 表示側と Service Worker が別々にバージョンを持つと、必ずずれる。
 * ずれた結果は「表示は新しいのにキャッシュは古い」で、
 * 更新が届いているかどうかを誰も判断できなくなる。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(ROOT, f), "utf8");

function appVersion() {
  const src = read("version.js");
  const scope = {};
  new Function("self", src)(scope);
  return scope.APP_VERSION;
}

test("バージョンは version.js だけが持つ", () => {
  const v = appVersion();
  assert.ok(v, "APP_VERSION が定義されていない");

  // sw.js が自前のバージョン定数を持ち直していないこと
  const sw = read("sw.js");
  assert.ok(
    /importScripts\(\s*["']\.\/version\.js["']\s*\)/.test(sw),
    "sw.js が version.js を読み込んでいない"
  );
  assert.ok(
    !/const\s+VERSION\s*=\s*["']/.test(sw),
    "sw.js が自前のバージョン定数を持っている（ずれる）"
  );

  // 表示側もハードコードしていないこと
  assert.ok(
    !new RegExp('["\']' + v.replace(/\./g, "\\.") + '["\']').test(read("app.js")),
    "app.js にバージョンが直書きされている（ずれる）"
  );
});

test("形式は 日付.連番（並べれば新旧が分かる）", () => {
  assert.match(appVersion(), /^\d{4}-\d{2}-\d{2}\.\d+$/);
});

test("キャッシュ名がバージョンから作られている", () => {
  // 上げ忘れると古いキャッシュが配られ続けるので、必ず連動させる
  assert.match(read("sw.js"), /const CACHE = "imakore-" \+ self\.APP_VERSION/);
});

test("version.js は Service Worker のキャッシュ対象に入っている", () => {
  assert.ok(read("sw.js").includes('"./version.js"'));
});

test("ページ側は app.js より先に version.js を読む", () => {
  const html = read("index.html");
  const v = html.indexOf('src="version.js"');
  const a = html.indexOf('src="app.js"');
  assert.ok(v !== -1, "version.js を読み込んでいない");
  assert.ok(v < a, "app.js より後に読み込んでいる");
});
