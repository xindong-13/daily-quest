#!/usr/bin/env node
/*
 * Artifact 清單 ⇄ 雲端同步表（給 Claude 在對話中用的小工具，App 本身不會載入這個檔）
 *
 * 為什麼要這個：App 的「🧩 Artifact」分頁讀的是使用者自己 Supabase 同步表裡的
 * 「同步代碼::artifacts」那一列。App 沒有 Claude 帳號權限，抓不到 artifact 清單，
 * 所以由 Claude 在對話中用 list_artifacts 拿到清單，再用這支寫進去。
 * repo 是公開的，清單（標題）不能放進 GitHub，只能放在使用者自己的雲端。
 *
 * 設定檔 artifacts-sync.config.json（*.json 已被 .gitignore 擋住，不會上傳）：
 *   { "url": "https://xxxx.supabase.co", "key": "anon key", "code": "同步代碼" }
 *
 * 用法：
 *   node artifacts-sync.js pending          列出 App 上標記「待刪除」的 artifact
 *   node artifacts-sync.js push 清單.json   寫入最新清單（list_artifacts 的 artifacts 陣列，
 *                                           或 {"artifacts":[...]}），並把已經不存在的
 *                                           待刪除項目從待刪除清單移掉
 */
'use strict';
const fs = require('fs');
const path = require('path');

const TABLE = 'daily_sync';
const CFG = path.join(__dirname, 'artifacts-sync.config.json');

function cfg() {
  if (!fs.existsSync(CFG)) die(`找不到 ${CFG}`);
  const c = JSON.parse(fs.readFileSync(CFG, 'utf8'));
  if (!c.url || !c.key || !c.code) die('設定檔缺 url / key / code');
  return c;
}
function die(m) { console.error(m); process.exit(1); }

async function sb(c, p, opts = {}) {
  const res = await fetch(c.url.replace(/\/+$/, '') + p, {
    ...opts,
    headers: {
      apikey: c.key,
      // 舊式 anon key（eyJ 開頭）要再放進 Authorization；新式 sb_publishable_ 金鑰只放 apikey
      ...(c.key.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + c.key }),
      'Content-Type': 'application/json', ...(opts.headers || {}),
    },
  });
  if (!res.ok) die(`Supabase ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res;
}
async function getRow(c, kind) {
  const res = await sb(c, `/rest/v1/${TABLE}?select=data&code=eq.${encodeURIComponent(`${c.code}::${kind}`)}`);
  const rows = await res.json();
  return rows.length ? rows[0].data : null;
}
async function putRow(c, kind, data) {
  await sb(c, `/rest/v1/${TABLE}`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ code: `${c.code}::${kind}`, data, updated_at: new Date().toISOString() }),
  });
}

function kindOf(a) {
  const t = String(a.type_title || '').toLowerCase();
  if (t === 'docs') return 'doc';
  if (t === 'slides') return 'slides';
  if (t === 'design') return 'design';
  return 'page';
}

async function main() {
  const [cmd, file] = process.argv.slice(2);
  const c = cfg();

  if (cmd === 'pending') {
    const d = await getRow(c, 'artifacts-del');
    console.log(JSON.stringify((d && d.requests) || [], null, 2));
    return;
  }

  if (cmd === 'push') {
    if (!file) die('要給清單檔');
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const arr = Array.isArray(raw) ? raw : raw.artifacts;
    if (!Array.isArray(arr)) die('清單檔格式不對');
    const items = arr
      .filter(a => !a.soft_deleted && a.rel !== 'shared')
      .map(a => ({ slug: a.slug, title: a.title, url: a.url, updated: a.updated_at || a.updated || '', kind: a.kind && ['page', 'doc', 'slides', 'design'].includes(a.kind) ? a.kind : kindOf(a) }));
    await putRow(c, 'artifacts', { updatedAt: new Date().toISOString(), items });

    // 已經刪掉（不在清單裡）的待刪除項目，從待刪除清單拿掉
    const d = await getRow(c, 'artifacts-del');
    const reqs = (d && d.requests) || [];
    const alive = new Set(items.map(i => i.slug));
    const left = reqs.filter(r => alive.has(r.slug));
    if (left.length !== reqs.length) await putRow(c, 'artifacts-del', { requests: left });
    console.log(`已寫入 ${items.length} 個 artifact；待刪除剩 ${left.length} 個`);
    return;
  }

  die('用法：node artifacts-sync.js pending | push 清單.json');
}

main().catch(e => die(String(e && e.stack || e)));
