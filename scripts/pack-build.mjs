// v451: 材料パックを作って置く（あさい「見る人は Neon を読まない」）。GitHub Actions から動かす。
//  見えないブラウザでアプリを開いて合言葉で鍵を開け、window.__bvBuildPack(日付) を呼ぶ（アプリが記録しながら全レースを計算して返す）。
//  返ってきたものを OUT_DIR（data ブランチの中身）に、pack/<日>/<作った時刻>/<会場>.json と index.json として書く。
//  使い方: SITE_URL=… ADMIN_KEY=… OUT_DIR=… node pack-build.mjs today [tomorrow | 20261201 …]
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, statSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const SITE = (process.env.SITE_URL || "https://velo.keirin.workers.dev").replace(/\/$/, "");
const KEY = process.env.ADMIN_KEY || "";
const OUT = process.env.OUT_DIR || "./out";
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const summary = (t) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, t + "\n"); };
if (!KEY) { console.error("ADMIN_KEY がありません"); process.exit(2); }
const jst = (offDays = 0) => { const t = new Date(Date.now() + 9 * 3600e3 + offDays * 86400e3); return t.toISOString().slice(0, 10).replace(/-/g, ""); };
const dates = (process.argv.slice(2).length ? process.argv.slice(2) : ["today"]).map((a) => (a === "today" ? jst(0) : a === "tomorrow" ? jst(1) : a.replace(/\D/g, "")));
const build = new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16).replace(":", "");

const idxPath = join(OUT, "index.json");
const index = existsSync(idxPath) ? JSON.parse(readFileSync(idxPath, "utf8")) : { v: 1, dates: {} };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 420, height: 900 }, timezoneId: "Asia/Tokyo", locale: "ja-JP",
  userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" });
page.on("console", (m) => { const t = m.text(); if (t.startsWith("[pack]")) log(t.slice(7)); else if (m.type() === "error") log("  ⚠ 画面のエラー:", t.slice(0, 200)); });
let okCount = 0; const lines = [];
try {
  await page.goto(SITE, { waitUntil: "domcontentloaded" });
  await page.evaluate((k) => localStorage.setItem("bv-admin-key", k), KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => typeof window.__bvBuildPack === "function", null, { timeout: 120_000 }).catch(() => { throw new Error("鍵が開きません（ADMIN_KEY が違うか、アプリが古い）"); });
  for (const d of dates) {
    log(`== ${d} の材料パックを作ります`);
    const t0 = Date.now();
    let res;
    try {
      res = JSON.parse(await page.evaluate(async (dd) => JSON.stringify(await window.__bvBuildPack(dd, (s) => console.log("[pack] " + s))), d));
    } catch (e) { log(`  ✗ ${d}: ${String(e?.message || e).slice(0, 300)}`); lines.push(`| ${d} | ❌ ${String(e?.message || e).slice(0, 80)} | | |`); continue; }
    for (const e of res.errors || []) log("  ⚠", e);
    if (!res.venues.length) { log(`  ${d}: 開催がありません（書かない）`); lines.push(`| ${d} | 開催なし | | |`); continue; }
    // v452: うまくいかなかったことが多い（Neon が止まっているなど）パックは置かない。前に置いた良いパックはそのまま
    const lim = Math.max(3, Math.ceil(res.races * 0.1));
    if (res.errors.length > lim) { log(`  ✗ ${d}: うまくいかなかったことが ${res.errors.length}件（${res.races}R）。多すぎるので置きません`); lines.push(`| ${d} | ❌ うまくいかなかったこと多すぎ（置かない） | | ${res.errors.length} |`); continue; }
    const dir = join(OUT, "pack", d, build);
    mkdirSync(dir, { recursive: true });
    let bytes = 0;
    for (const [name, body] of Object.entries(res.files)) {
      if (name === "_") continue;
      const txt = JSON.stringify(body); bytes += txt.length;
      writeFileSync(join(dir, `${name}.json`), txt);
    }
    // 同じ日の古いものは消す
    for (const b of readdirSync(join(OUT, "pack", d))) if (b !== build) rmSync(join(OUT, "pack", d, b), { recursive: true, force: true });
    index.v = 2;
    index.dates[d] = { build, at: res.at, venues: res.venues, pids: res.pids, ok: true, races: res.races, errors: res.errors.length };
    okCount++;
    const mb = (bytes / 1e6).toFixed(1);
    log(`  ✓ ${d}: ${res.venues.length}会場・${res.races}R・${mb}MB・${Math.round((Date.now() - t0) / 1000)}秒・うまくいかなかったこと ${res.errors.length}件`);
    lines.push(`| ${d} | ✅ ${res.venues.length}会場・${res.races}R | ${mb}MB | ${res.errors.length} |`);
  }
} catch (e) {
  log("うまくいきませんでした:", e?.message || e);
  await page.screenshot({ path: "pack-error.png", fullPage: true }).catch(() => undefined);
}
await browser.close();
// 昨日より前の日は消す
const keep = jst(-1);
for (const d of Object.keys(index.dates)) if (d < keep) { delete index.dates[d]; rmSync(join(OUT, "pack", d), { recursive: true, force: true }); }
if (existsSync(join(OUT, "pack"))) for (const d of readdirSync(join(OUT, "pack"))) if (!index.dates[d] && statSync(join(OUT, "pack", d)).isDirectory()) rmSync(join(OUT, "pack", d), { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
writeFileSync(idxPath, JSON.stringify(index));
summary(`## 材料パック（作った時刻 ${build}）\n\n| 日 | 結果 | 大きさ | うまくいかなかったこと |\n|---|---|---|---|\n${lines.join("\n")}`);
process.exit(okCount ? 0 : 1);
