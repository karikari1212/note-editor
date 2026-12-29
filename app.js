/* 画面の切り替え、自動保存、下書き一覧 */
import {
  addImages, focusTitle, isComposing, onEdit, readDraft, setNotifier, setTitle, settle, showDraft,
} from './editor.js';
import { exportText, exportWord, printDraft } from './export.js';
import { cleanUp, getDraft, listDrafts, newId, saveDraft, setDeleted } from './storage.js';
import { paused, schedule, startSync, syncNow } from './sync-view.js';

const $ = (selector) => document.querySelector(selector);
const listView = $('#list-view');
const editView = $('#edit-view');
const status = $('#status');

/* ---------- お知らせ ---------- */
let toastTimer = 0;
function toast(message, action) {
  $('#toast-text').textContent = message;
  const button = $('#toast-action');
  button.hidden = !action;
  if (action) {
    button.textContent = action.label;
    button.onclick = () => { $('#toast').hidden = true; action.run(); };
  }
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 8000);
}
setNotifier(toast);

/* ---------- 自動保存 ---------- */
const SAVE_DELAY = 600;
const RETRY_DELAY = 5000;
// ほかのタブやウィンドウへの連絡。ブラウザの保護機能で使えなくても、編集と保存は続けられるようにする
let channel = null;
try { channel = new BroadcastChannel('note-editor'); } catch (error) { console.warn(error); }

let current = null; // 開いている下書き { id, rev, createdAt }
let dirty = false;
let failed = false;
let timer = 0;
let saving = Promise.resolve();

/* タブの名前と、印刷用の題名。PDF のファイル名にもなる */
function showName() {
  const title = $('#title').value.trim();
  document.title = title || '無題';
  $('#print-title').textContent = title;
}

/* 同期が止まっているときは、この端末にしか保存されていないことを示す */
const savedText = () => (paused() ? '保存済み（同期は停止中）' : '保存済み');

function markDirty() {
  if (!current) return;
  showName();
  dirty = true;
  if (!failed) status.textContent = '保存中…';
  if (!timer) timer = setTimeout(save, SAVE_DELAY);
}

function save() {
  clearTimeout(timer);
  timer = 0;
  saving = saving.then(writeCurrent);
  return saving;
}

async function writeCurrent() {
  if (!dirty || !current) return;
  const { empty, ...content } = readDraft();
  dirty = false;
  if (empty && !current.rev) { // 何も書いていない新規の下書きは残さない
    status.textContent = '';
    return;
  }
  try {
    const { draft, clash } = await saveDraft({ id: current.id, createdAt: current.createdAt, ...content }, current.rev);
    if (!current.rev) navigator.storage?.persist?.().catch(() => {}); // 空き容量が減っても消されにくくする
    current.rev = draft.rev;
    if (clash) {
      current.id = draft.id;
      history.replaceState(null, '', `#/d/${draft.id}`);
      setTitle(draft.title);
      showName();
      toast('別の画面でも同じ下書きが編集されていたため、こちらの内容は別の下書きとして保存しました。');
    }
    failed = false;
    channel?.postMessage({ id: draft.id });
    schedule();
    if (!dirty) status.textContent = savedText();
  } catch (error) {
    console.error(error);
    dirty = true;
    if (!failed) toast('保存できませんでした。端末の空き容量を確認してください。この画面を閉じずにお待ちください。');
    failed = true;
    status.textContent = '保存できていません';
    if (!timer) timer = setTimeout(save, RETRY_DELAY);
  }
}

onEdit(markDirty);
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
window.addEventListener('pagehide', save);
window.addEventListener('beforeunload', (event) => { if (failed && dirty) event.preventDefault(); });
window.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.code !== 'KeyS') return;
  event.preventDefault();
  if (current) save();
});

/* ---------- 下書き一覧 ---------- */
function formatDate(time) {
  const date = new Date(time);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleString('ja-JP', {
    year: sameYear ? undefined : 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function makeRow(draft) {
  const row = $('#row').content.firstElementChild.cloneNode(true);
  const name = draft.title || '無題';
  row.querySelector('a').href = `#/d/${draft.id}`;
  row.querySelector('.row-title').textContent = name;
  row.querySelector('.row-preview').textContent = draft.preview;
  row.querySelector('time').textContent = formatDate(draft.updatedAt);
  const remove = row.querySelector('button');
  remove.setAttribute('aria-label', `「${name}」を削除`);
  remove.addEventListener('click', () => changeDeleted(draft.id, true, name));
  return row;
}

async function renderList() {
  try {
    const drafts = await listDrafts();
    $('#drafts').replaceChildren(...drafts.map(makeRow));
    $('#no-drafts').hidden = drafts.length > 0;
  } catch (error) {
    console.error(error);
    toast('下書きを読み込めませんでした。ブラウザのプライベートモードでは保存できないことがあります。');
  }
}

async function changeDeleted(id, deleted, name) {
  try {
    await setDeleted(id, deleted);
    channel?.postMessage({ id });
    schedule();
    await renderList();
    if (deleted) toast(`「${name}」を削除しました`, { label: '元に戻す', run: () => changeDeleted(id, false, name) });
  } catch (error) {
    console.error(error);
    toast(deleted ? '削除できませんでした。' : '元に戻せませんでした。');
  }
}

$('#new').addEventListener('click', () => { location.hash = `#/d/${newId()}`; });

/* ---------- 書き出し ---------- */
$('#export-menu').addEventListener('click', async (event) => {
  const kind = event.target.closest('button')?.dataset.export;
  if (!kind) return;
  $('#export-menu').hidePopover();
  await settle();
  const draft = readDraft();
  if (draft.empty) {
    toast('まだ何も書かれていません。');
    return;
  }
  try {
    if (kind === 'pdf') {
      await printDraft();
      return;
    }
    if (kind === 'text') {
      toast(`「${exportText(draft)}」を書き出しました。`);
      return;
    }
    toast('Wordファイルを作っています…');
    const { name, missing } = await exportWord(draft);
    toast(`「${name}」を書き出しました。${missing ? `見つからなかった画像${missing}枚は入っていません。` : ''}`);
  } catch (error) {
    console.error(error);
    toast('書き出せませんでした。初めてWordで書き出すときは、ネットにつながっているか確認してください。');
  }
});

/* ---------- 画面の切り替え ---------- */
let cameFromList = false;

// 一覧から来たときは履歴を戻る。端末の「戻る」で編集画面に戻ってしまうのを防ぐ
$('#back').addEventListener('click', (event) => {
  if (!cameFromList) return;
  event.preventDefault();
  history.back();
});

async function openDraft(id) {
  const stored = await getDraft(id);
  if (stored?.deletedAt) {
    toast('この下書きは削除されています。');
    history.replaceState(null, '', '#');
    await showList();
    return;
  }
  cameFromList = !listView.hidden;
  listView.hidden = true;
  editView.hidden = false;
  showDraft(stored ?? { title: '', body: [] });
  showName();
  current = { id, rev: stored?.rev ?? null, createdAt: stored?.createdAt ?? Date.now() };
  status.textContent = stored ? savedText() : '';
  if (!stored) focusTitle();
}

async function showList() {
  current = null;
  editView.hidden = true;
  listView.hidden = false;
  document.title = '下書きエディタ';
  await renderList();
}

async function route() {
  const id = location.hash.match(/^#\/d\/([\w-]+)$/)?.[1];
  if (current) {
    if (id === current.id) return;
    await settle();
    await save();
    if (dirty) { // 保存できないまま移ると消えるので、元の画面にとどまる
      history.replaceState(null, '', `#/d/${current.id}`);
      toast('まだ保存できていないため、この画面を開いたままにしています。');
      return;
    }
    current = null;
  }
  try {
    await (id ? openDraft(id) : showList());
  } catch (error) {
    console.error(error);
    toast('下書きを開けませんでした。');
    await showList();
  }
}

let routing = Promise.resolve();
function queueRoute() { routing = routing.then(route); return routing; }
window.addEventListener('hashchange', queueRoute);

/* 別のタブや端末で保存されたら、こちらに未保存の変更がないときだけ取り込む */
async function refresh(ids) {
  if (!listView.hidden) { await renderList(); return; }
  const opened = current;
  if (!opened || !ids.includes(opened.id)) return;
  const stored = await getDraft(opened.id);
  if (current !== opened || dirty || isComposing() || !stored || stored.deletedAt || stored.rev === opened.rev) return;
  showDraft(stored, { keepPlace: true });
  showName();
  opened.rev = stored.rev;
}
channel?.addEventListener('message', ({ data }) => { refresh([data.id]).catch(console.error); });

/* 画像を画面のどこに落としても、ページが画像に切り替わらないようにする */
const hasFiles = (event) => event.dataTransfer?.types.includes('Files');
window.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault(); });
window.addEventListener('drop', (event) => {
  if (!hasFiles(event) || event.defaultPrevented) return;
  event.preventDefault();
  if (current) addImages([...event.dataTransfer.files].filter((file) => file.type.startsWith('image/')));
});

// Google から戻ってきたときは URL に結果が付いているので、画面を決める前に片付ける
try {
  startSync({
    toast,
    save: async () => { if (current) { await settle(); await save(); } },
    refresh: async (ids) => {
      for (const id of ids) channel?.postMessage({ id });
      await refresh(ids);
    },
  });
} catch (error) { console.error(error); }
queueRoute().then(cleanUp).then(syncNow).catch(console.error);
// オフライン用。使えない設定のブラウザでは、参照しただけでエラーになることがある
try { navigator.serviceWorker?.register('sw.js').catch(console.warn); } catch (error) { console.warn(error); }
