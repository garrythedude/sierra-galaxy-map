/* The build number for the page as it is in the repository, which has none of its own: asks GitHub for main's commit
   count and keeps the answer for 10 min. window.MAP_BUILD becomes a promise of { n, sha, date }, or of null when there is
   nothing to show; tools/build.js writes the object itself into the built page and leaves this file out. */
window.MAP_BUILD = (async () => {
  'use strict';
  const params = new URLSearchParams(location.search);
  if (['ref', 'diff', 'game'].some(k => params.has(k))) return null; // main's number is not shown there
  const KEY = 'build-v1', TTL = 10 * 60e3;
  let b = null;
  try { b = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* no storage */ }
  if (b && Date.now() - b.at <= TTL) return b;
  try {
    const r = await fetch('https://api.github.com/repos/garrythedude/sierra-galaxy-map/commits?sha=main&per_page=1');
    if (!r.ok) throw r.status;
    const [c] = await r.json();
    const last = /[?&]page=(\d+)>; rel="last"/.exec(r.headers.get('link') || '');
    b = { n: last ? +last[1] : 1, sha: c.sha.slice(0, 7), date: c.commit.committer.date, at: Date.now() };
    try { localStorage.setItem(KEY, JSON.stringify(b)); } catch (e) { /* no storage */ }
  } catch (e) { /* offline or rate-limited: an older answer, or nothing */ }
  return b;
})();
