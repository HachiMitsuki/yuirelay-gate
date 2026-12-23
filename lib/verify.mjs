import { isVersion } from './rules.mjs';

async function siteOK(site, fetch, version) {
  const origin = new URL(site).origin;
  const get = (path, options) => fetch(new URL(path, origin).href, {
    ...options, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  const page = await get('/');
  if (page.status !== 200 || !/(?:^|;)\s*frame-ancestors\s+'none'\s*(?:;|$)/i.test(page.headers.get('content-security-policy'))) return false;
  const html = await page.text();
  const pattern = new RegExp('(?:^|[^0-9.])' + version.replaceAll('.', '\\.') + '(?![0-9.])');
  let found = false;
  for (const [, , path] of html.matchAll(/<script\b[^>]*?\ssrc\s*=\s*(["'])(.*?)\1/gi)) {
    const url = new URL(path, origin);
    if (url.origin !== origin || url.username || url.password || !/^\/assets\/[^/]+\.js$/.test(url.pathname)) continue;
    const response = await get(url);
    if (response.status === 200 && pattern.test(await response.text())) {
      found = true;
      break;
    }
  }
  if (!found || (await get('/api/auth/config')).status !== 200 || (await get('/api/auth/me')).status !== 401) return false;
  const mcp = await get('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  return mcp.status === 401;
}

export async function verifyLive({ api, fetch, sleep, cfg, sha, version }) {
  const { appId, checks, timeoutMinutes } = cfg.cloudflare;
  const failed = { ok: false, notes: ['本番の確認ができませんでした'] };
  if (!isVersion(version) || !checks.length || !cfg.sites.length) return failed;
  try {
    const deadline = Date.now() + timeoutMinutes * 60000;
    for (let poll = 0; ; poll++) {
      const runs = (await api.checks(sha)).filter(r => r.app?.id === appId && checks.includes(r.name));
      if (runs.some(r => r.status === 'completed' && r.conclusion !== 'success')) return failed;
      if (checks.every(name => runs.some(r => r.name === name))
        && runs.every(r => r.status === 'completed' && r.conclusion === 'success')) break;
      if (poll >= timeoutMinutes * 4 || Date.now() + 15000 > deadline) return failed;
      await sleep(15000);
    }
    for (let attempt = 0; attempt <= 9; attempt++) {
      if (attempt) await sleep(20000);
      try {
        const results = await Promise.all(cfg.sites.map(site => siteOK(site, fetch, version)));
        if (results.every(Boolean)) return { ok: true, notes: [
          `Cloudflare の「公開できた」の印: ${cfg.sites.length} か所とも確かめました`,
          `本番の画面の版: v${version}`, '鍵なし・ログインなしの頼みを断ること: 確かめました',
        ] };
      } catch {
        // 公開の直後は前の版が混ざるため、同じ条件ですべて確認し直す。
      }
    }
  } catch {
    return failed;
  }
  return failed;
}
