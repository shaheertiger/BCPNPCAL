#!/usr/bin/env node
// One-off IndexNow submission for bcpnpcalculator.ca
// Submits every URL in the generated sitemap to Bing's IndexNow endpoint.
//
// Reads the auto-generated sitemap (dist/sitemap-0.xml) so the submitted URLs
// always match what Astro actually built. Run `npm run build` first.
//
// Usage:
//   node scripts/indexnow-submit.mjs            # submit all sitemap URLs
//   node scripts/indexnow-submit.mjs <url> ...  # submit only the given URLs
//   node scripts/indexnow-submit.mjs --urls-file docs/indexnow-removed-2026-12-03.txt
//                                               # submit the URLs/paths listed in a file
//   node scripts/indexnow-submit.mjs --since <sha> [<url> ...]
//                                               # also submit URLs REMOVED since <sha> (deleted pages)
//   add --dry-run to any of these to print the list without submitting
// Removed URLs (now 404/410/301) are never in the sitemap, but Bing keeps recrawling them until
// IndexNow is told (Bing Webmaster, Dec 3 2026: "Notify IndexNow of dead links").
//
// Prerequisite: the key file public/<KEY>.txt must already be deployed at
//   https://bcpnpcalculator.ca/<KEY>.txt
// otherwise the IndexNow endpoint will reject the request with HTTP 403.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const HOST = 'bcpnpcalculator.ca';
const KEY = '9b8e65475513416389b3e69bffd3a987';
const KEY_LOCATION = `https://${HOST}/${KEY}.txt`;
const ENDPOINT = 'https://api.indexnow.org/IndexNow';
const BATCH_SIZE = 100;

function readSitemapUrls() {
  // Prefer the freshly-built sitemap; fall back to any other generated shards.
  const candidates = [
    path.join(ROOT, 'dist', 'sitemap-0.xml'),
    path.join(ROOT, 'dist', 'sitemap-index.xml'),
  ];
  const sitemapPath = candidates.find((p) => fs.existsSync(p));
  if (!sitemapPath) {
    console.error(
      'No generated sitemap found in dist/. Run `npm run build` before submitting.'
    );
    process.exit(1);
  }
  const xml = fs.readFileSync(sitemapPath, 'utf-8');
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((m) => m[1].trim())
    // sitemap-index.xml lists child sitemaps, not pages — drop those.
    .filter((u) => !/sitemap[-\w]*\.xml$/.test(u));
}

async function submitBatch(urlList) {
  const body = {
    host: HOST,
    key: KEY,
    keyLocation: KEY_LOCATION,
    urlList,
  };
  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const text = await res.text().catch(() => '');
  return { status: res.status, text };
}

// Pages deleted since <sha>: src/pages/**/*.astro|md files mapped to their URLs (dynamic routes skipped).
function removedSince(since) {
  const out = execFileSync('git', ['diff', '--name-status', since, 'HEAD', '--', 'src/pages'], { cwd: ROOT, encoding: 'utf8' });
  const urls = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^(D|R\d*)\s+src\/pages\/(\S+?)\.(astro|md|mdx)(\s|$)/);
    if (!m || m[2].includes('[')) continue;
    const p = ('/' + m[2]).replace(/\/index$/, '') || '/';
    urls.push(`https://${HOST}${p}`);
  }
  return urls;
}

function toUrl(s) {
  const t = s.trim();
  if (t.startsWith('https://')) return t;
  if (t.startsWith('/')) return `https://${HOST}${t}`;
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const cliUrls = [];
  let listMode = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--urls-file') {
      listMode = true;
      for (const l of fs.readFileSync(args[++i], 'utf-8').split('\n')) { const u = toUrl(l); if (u) cliUrls.push(u); }
    } else if (args[i] === '--since') {
      listMode = true;
      const removed = removedSince(args[++i]);
      console.log(`${removed.length} page(s) removed since ${args[i]}`);
      cliUrls.push(...removed);
    } else if (args[i] !== '--dry-run') cliUrls.push(args[i]);
  }
  const urls = cliUrls.length || listMode ? [...new Set(cliUrls)] : readSitemapUrls();

  if (!urls.length) {
    if (listMode) { console.log('No URLs to submit.'); return; }
    console.error('No URLs to submit.');
    process.exit(1);
  }

  if (args.includes('--dry-run')) {
    console.log(`Dry run: ${urls.length} URL(s) would be submitted:`);
    for (const u of urls) console.log(`  ${u}`);
    return;
  }

  console.log(`Submitting ${urls.length} URL(s) to ${ENDPOINT}`);
  console.log(`Key location: ${KEY_LOCATION}`);

  let ok = 0;
  let fail = 0;
  for (let i = 0; i < urls.length; i += BATCH_SIZE) {
    const batch = urls.slice(i, i + BATCH_SIZE);
    try {
      const { status, text } = await submitBatch(batch);
      const label = `Batch ${i / BATCH_SIZE + 1} (${batch.length} URLs)`;
      if (status >= 200 && status < 300) {
        console.log(`${label}: ${status} OK`);
        ok += batch.length;
      } else {
        console.warn(`${label}: ${status} ${text}`);
        fail += batch.length;
      }
    } catch (err) {
      console.error(`Batch starting at ${i} failed:`, err.message);
      fail += batch.length;
    }
  }

  console.log(`\nDone. ${ok} accepted, ${fail} failed.`);
  process.exit(fail ? 1 : 0);
}

main();
