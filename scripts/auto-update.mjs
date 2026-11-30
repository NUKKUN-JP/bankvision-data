// v448: 記録の自動更新（あさい「データベースを最新の日付に更新するのを自動化」）。GitHub Actions から毎朝動かす。
//  見えないブラウザでアプリを開き、合言葉で鍵を開けて、設定の「記録を更新（昨日まで）」を押し、終わるまで待つ。
//  更新の中身は手で押したときとまったく同じ（アプリの仕組みをそのまま使う）。
//  使い方: SITE_URL=https://… ADMIN_KEY=… node auto-update.mjs   （playwright が要る）
import { chromium } from "playwright";
import { appendFileSync } from "node:fs";

const SITE = (process.env.SITE_URL || "https://velo.keirin.workers.dev").replace(/\/$/, "");
const KEY = process.env.ADMIN_KEY || "";
const LIMIT_MIN = Number(process.env.LIMIT_MIN || 330);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const summary = (t) => { if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, t + "\n"); };
if (!KEY) { console.error("ADMIN_KEY がありません（GitHub の Secrets に登録してください）"); process.exit(2); }

const browser = await chromium.launch();
// v448b: 日本の時刻・日本語で動かす（GitHub のパソコンは世界標準時。「昨日」がずれないように）
const page = await browser.newPage({ viewport: { width: 420, height: 900 }, timezoneId: "Asia/Tokyo", locale: "ja-JP",
  // v449b: 見えないブラウザの名乗り（HeadlessChrome）を、ふつうのスマホの Chrome にする（ロボットとして断られないように）
  userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36" });
page.setDefaultTimeout(90_000);
// v448b: うまくいかなかった理由を残す（サーバーの返事のエラー・画面のエラー）
const seen = new Set();
const note = (t) => { const k = t.slice(0, 160); if (seen.has(k) || seen.size > 60) return; seen.add(k); log("  ⚠", k); };
page.on("console", (m) => { if (m.type() === "error") note(`画面のエラー: ${m.text()}`); });
page.on("pageerror", (e) => note(`画面のエラー: ${e.message}`));
page.on("response", async (r) => {
  try {
    const u = r.url(); if (!/_serverFn|_server|\/api\//.test(u)) return;
    const name = decodeURIComponent(u.split("/").pop() || "").slice(0, 60);
    if (r.status() >= 400) { note(`サーバー ${r.status()} ${name}: ${(await r.text()).slice(0, 160)}`); return; }
    const t = await r.text(); const m = t.match(/"ok":false[^}]{0,200}/); if (m) note(`サーバーの返事 ${name}: ${m[0]}`);
  } catch { /* 読めない返事は飛ばす */ }
});
page.on("requestfailed", (q) => { if (/_serverFn|_server/.test(q.url())) note(`届かなかった: ${q.failure()?.errorText ?? ""}`); });
let code = 0;
try {
  await page.goto(SITE, { waitUntil: "domcontentloaded" });
  await page.evaluate((k) => localStorage.setItem("bv-admin-key", k), KEY);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "設定", exact: true }).click();
  const btn = page.getByRole("button", { name: /記録を更新|更新中/ });
  const gate = page.locator("[data-admin-gate]");
  await Promise.race([btn.waitFor(), gate.waitFor()]);
  if (await gate.isVisible().catch(() => false)) throw new Error("鍵が開きません（ADMIN_KEY が違うか、サーバーに登録されていません）");
  const dates = async () => (await page.locator("[data-ba-row]").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  // 記録の日付がサーバーから読めるまで待つ（決り手の行が「—」でなくなるまで。最大60秒）
  for (let i = 0; i < 60; i++) { const t = (await page.locator("[data-ba-row]").allInnerTexts()).join(" "); if (!/—/.test(t)) break; await page.waitForTimeout(1000); }
  const before = await dates();
  log("更新前:", before.join(" / "));
  await btn.waitFor({ state: "visible" });
  if (await btn.isEnabled()) await btn.click(); else log("すでに更新中でした。終わるまで待ちます");
  const t0 = Date.now(); let lastMsg = "";
  for (;;) {
    await page.waitForTimeout(Number(process.env.POLL_MS || 20_000));
    const text = await page.locator("main").innerText().catch(() => "");
    const msg = (text.match(/記録[^\n]*(追いつきました|止めました|更新中[^\n]*|待ってやり直します[^\n]*)/) || [""])[0];
    if (msg && msg !== lastMsg) { log(msg); lastMsg = msg; }
    // 画面の赤いエラーの文（どの表がなぜ止まったか）
    for (const e of await page.locator("main p.text-\\[\\#dc2626\\]").allInnerTexts().catch(() => [])) if (e.trim()) note(`エラーの文: ${e}`);
    if (/記録の更新を止めました/.test(text)) { code = 1; log("失敗で止まりました"); break; }
    if (/昨日まで追いつきました/.test(text)) { log("昨日まで追いつきました"); break; }
    // ボタンが押せる状態に戻り、知らせも消えていたら終わり
    if ((await btn.isEnabled().catch(() => false)) && !/更新中|待って/.test(text) && Date.now() - t0 > Number(process.env.MIN_MS || 60_000)) { log("更新が終わりました"); break; }
    if (Date.now() - t0 > LIMIT_MIN * 60_000) { code = 1; log(`${LIMIT_MIN}分たっても終わらないので止めます（次の回は続きから取り込みます）`); break; }
  }
  if (code) await page.screenshot({ path: "auto-update-error.png", fullPage: true }).catch(() => undefined);
  const after = await dates();
  log("更新後:", after.join(" / "));
  summary(`## 記録の自動更新 ${code ? "❌ うまくいきませんでした" : "✅ 済み"}\n\n| 表 | 更新前 | 更新後 |\n|---|---|---|\n` + after.map((a, i) => { const [k, ...v] = a.split(" "); return `| ${k} | ${(before[i] || "").split(" ").slice(1).join(" ")} | ${v.join(" ")} |`; }).join("\n") + (lastMsg ? `\n\n最後の知らせ：${lastMsg}` : ""));
} catch (e) {
  code = 1; console.error("うまくいきませんでした:", e?.message || e); summary(`## 記録の自動更新 ❌\n\n${e?.message || e}`);
  await page.screenshot({ path: "auto-update-error.png", fullPage: true }).catch(() => undefined);
}
await browser.close();
process.exit(code);
