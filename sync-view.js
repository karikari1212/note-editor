/* 同期の表示と、同期を始めるきっかけ */
import { configured, finishLogin, forgetToken, hasToken, login } from './drive.js';
import { hasUnsent, sync } from './sync.js';

const ON_KEY = 'note-editor-sync-on';
const AFTER_EDIT = 15000;
const INTERVAL = 60000;
const $ = (selector) => document.querySelector(selector);

let app = null; // { toast, save, refresh }
let running = null;
let again = false;
let timer = 0;
let problem = '';
let lastDone = 0;

const enabled = () => configured && localStorage.getItem(ON_KEY) === '1';
/* ログインの期限が切れて、同期が止まっているか */
export const paused = () => { try { return enabled() && !hasToken(); } catch { return false; } };

function draw() {
  const on = enabled();
  const stopped = on && !hasToken();
  $('#sync').hidden = !configured;
  $('#sync-login').hidden = on && !stopped;
  $('#sync-login').textContent = stopped ? '同期を再開' : 'Google Driveと同期';
  $('#sync-now').hidden = !on || stopped;
  $('#sync-now').disabled = Boolean(running);
  $('#sync-stop').hidden = !on;
  let text = 'PCとスマホで同じ下書きを使えます。';
  if (stopped) text = '同期が止まっています。Googleの決まりで約1時間ごとに再開が必要です。';
  else if (running) text = '同期しています…';
  else if (on && problem) text = problem;
  else if (on) text = lastDone ? `${new Date(lastDone).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })} に同期しました。` : '同期します。';
  $('#sync-text').textContent = text;
  $('#local-only').hidden = on;
}

function explain(error) {
  if (error.kind === 'full') return 'Google Driveの空き容量が足りないため、同期できません。';
  if (error.kind === 'old') return 'このアプリが古いため同期できません。ページを再読み込みしてください。';
  if (error.kind === 'busy') return 'Google Driveが混み合っています。あとで自動的にやり直します。';
  if (!navigator.onLine || error instanceof TypeError || error.name === 'TimeoutError') return 'ネットにつながっていません。つながると自動的に同期します。';
  return '同期できませんでした。あとで自動的にやり直します。';
}

async function once() {
  let changed = null;
  try {
    const result = await sync();
    changed = result.changed;
    problem = '';
    if (result.ran) lastDone = Date.now();
    if (result.ran && !result.complete) schedule(3000);
  } catch (error) {
    if (error.kind !== 'login') { console.warn(error); problem = explain(error); }
    changed = error.changed;
  }
  if (changed?.size) {
    await app.refresh([...changed.keys()]);
    const copies = [...changed.values()].filter((kind) => kind === 'copy').length;
    if (copies) app.toast(`両方の端末で編集された下書きがあったため、片方を別の下書きとして残しました（${copies}件）。`);
  }
}

export async function syncNow() {
  if (!enabled()) return;
  if (!hasToken()) { draw(); return; }
  clearTimeout(timer);
  timer = 0;
  if (running) { again = true; return; }
  running = once();
  draw();
  try { await running; } finally {
    running = null;
    draw();
  }
  if (again) { again = false; schedule(1000); }
}

/* 書いているあいだに何度も送らないよう、少しまとめる */
export function schedule(delay = AFTER_EDIT) {
  if (!timer) timer = setTimeout(() => { timer = 0; syncNow().catch(console.error); }, delay);
}

export function startSync(hooks) {
  app = hooks;
  if (!configured) return;
  const result = finishLogin();
  if (result === 'ok') localStorage.setItem(ON_KEY, '1');
  if (result === 'denied') app.toast('Google Driveの利用が許可されなかったため、同期は始めていません。');
  if (result === 'failed') app.toast('Googleへのログインを完了できませんでした。もう一度お試しください。');

  $('#sync-login').addEventListener('click', async () => { await app.save(); login(); });
  $('#sync-now').addEventListener('click', () => syncNow());
  $('#sync-stop').addEventListener('click', async () => {
    const unsent = await hasUnsent();
    localStorage.removeItem(ON_KEY);
    forgetToken();
    problem = '';
    draw();
    app.toast(`この端末の同期を止めました。下書きは残っています。${unsent ? 'まだ送っていない編集があります。' : ''}`);
  });
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) await app.save(); // 画面を離れるときは、待たずに送る
    syncNow().catch(console.error);
  });
  window.addEventListener('online', () => syncNow().catch(console.error));
  setInterval(() => { if (!document.hidden) syncNow().catch(console.error); else draw(); }, INTERVAL);
  draw();
}
