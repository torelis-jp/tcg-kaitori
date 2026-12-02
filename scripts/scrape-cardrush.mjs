// scripts/scrape-cardrush.mjs
// カードラッシュ(ポケカ)の買取価格一覧を全ページ取得し、tcg-kaitori/data.json を生成する。
// GitHub Actions(GitHubのサーバー)上で実行する前提。Node 20+（グローバル fetch 使用）。
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const BASE = 'https://cardrush.media/pokemon/buying_prices';
const QS   = '?displayMode=%E3%83%AA%E3%82%B9%E3%83%88&limit=100&page=';
const OUT  = 'tcg-kaitori/data.json';         // 公開先(ツール/GASが読むJSON)
const CONC = 6;                                // 同時取得数
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ja,en-US;q=0.8,en;q=0.6',
  'Referer': 'https://cardrush.media/pokemon/buying_prices'
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1ページ分のHTMLを取得して __NEXT_DATA__ の pageProps を返す(失敗時リトライ)
async function fetchPage(pg, tries = 4) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(BASE + QS + pg, { headers: HEADERS });
      if (res.status === 200) {
        const html = await res.text();
        const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
        if (m) {
          try { return JSON.parse(m[1]).props.pageProps; } catch (_) {}
        }
      } else if (res.status === 403 || res.status === 429) {
        // ブロック/レート制限 → 少し待って再試行
        await sleep(1500 * (i + 1)); continue;
      }
    } catch (_) {}
    await sleep(600 * (i + 1));
  }
  return null;
}

function toCard(x) {
  if (!x || x.product_category !== 'シングル') return null;   // シングルのみ
  const amt = Number(x.amount) || 0; if (amt <= 0) return null;
  return {
    name: x.name || '',
    code: x.model_number || '',
    rarity: x.rarity || '',
    price: amt,                                                // カードラッシュ買取額
    img: (x.ocha_product && x.ocha_product.image_source) || ''
  };
}

const cards = [];

// 1ページ目で lastPage を把握
const first = await fetchPage(1);
if (!first) { console.error('ERROR: page 1 fetch failed (blocked?)'); process.exit(1); }
const lastPage = Number(first.lastPage) || 1;
(first.buyingPrices || []).forEach((x) => { const c = toCard(x); if (c) cards.push(c); });
console.log('lastPage =', lastPage);

// 2..lastPage を並列取得
let pg = 2;
let failed = [];
async function worker() {
  while (pg <= lastPage) {
    const my = pg++;
    const pp = await fetchPage(my);
    if (!pp) { failed.push(my); continue; }
    (pp.buyingPrices || []).forEach((x) => { const c = toCard(x); if (c) cards.push(c); });
  }
}
await Promise.all(Array.from({ length: CONC }, () => worker()));

// 失敗ページをもう一度だけ丁寧に再取得
for (const p of failed.slice()) {
  const pp = await fetchPage(p, 6);
  if (pp) { (pp.buyingPrices || []).forEach((x) => { const c = toCard(x); if (c) cards.push(c); }); failed = failed.filter((f) => f !== p); }
}

const out = {
  updatedAt: new Date().toISOString(),
  source: 'cardrush.media/pokemon/buying_prices',
  count: cards.length,
  lastPage,
  failedPages: failed,
  cards
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(out));
console.log('wrote', OUT, '| cards =', cards.length, '| failedPages =', failed.length);
if (cards.length === 0) { console.error('ERROR: 0 cards'); process.exit(1); }
