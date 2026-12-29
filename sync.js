/* 端末間の同期。
   下書きは編集した版ごとに別のファイルとして置き、上書きをしない。版には「どの版から編集したか」を付ける。
   同じ版から2つの版ができていたら両端末で編集されたということなので、片方を別の下書きにして両方残す */
import { addFile, DriveError, hasToken, listFiles, readFile, removeFile } from './drive.js';
import { allDrafts, applyDraft, getDraft, getImage, putImage } from './storage.js';

const NOTES_KEY = 'note-editor-synced';
const SEEN_LIMIT = 20;
const IMAGE_LIMIT = 7 * 24 * 60 * 60 * 1000;

/* 下書きごとの記録 { base: Drive と一致した最後の版, seen: それより前の版 } */
const readNotes = () => JSON.parse(localStorage.getItem(NOTES_KEY) ?? '{}');
function note(id, version) {
  const notes = readNotes();
  const { base, seen = [] } = notes[id] ?? {};
  if (base === version) return;
  notes[id] = { base: version, seen: (base ? [...seen, base] : seen).filter((item) => item !== version).slice(-SEEN_LIMIT) };
  localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
}

const imagesOf = (draft) => (draft.deletedAt ? [] : draft.body.flatMap((op) => (op.insert?.image ? [op.insert.image.id] : [])));
const sameContent = (a, b) => a.title === b.title && JSON.stringify(a.body) === JSON.stringify(b.body);

function sort(files) {
  const drafts = new Map(); // 下書きの id → その版のファイル
  const images = new Map(); // 画像の id → ファイル
  for (const file of files) {
    const { kind, draft, image } = file.props;
    if (kind === 'draft') drafts.set(draft, [...(drafts.get(draft) ?? []), file]);
    if (kind === 'image') images.set(image, file);
  }
  return { drafts, images };
}

/* ---------- 送る ---------- */
async function sendImages(draft, remote) {
  for (const id of imagesOf(draft)) {
    if (remote.images.has(id)) continue;
    const image = await getImage(id);
    if (!image) continue;
    const props = { kind: 'image', image: id, width: String(image.width), height: String(image.height) };
    remote.images.set(id, await addFile(`image-${id}`, props, image.blob));
  }
}

async function sendDraft(draft, remote) {
  await sendImages(draft, remote); // 文章が先に届いて画像が欠けることがないよう、画像から送る
  const base = readNotes()[draft.id]?.base ?? '';
  const props = { kind: 'draft', draft: draft.id, version: draft.rev, parent: base === draft.rev ? '' : base };
  if (draft.deletedAt) props.deleted = '1';
  const { rev, ...content } = draft.deletedAt ? { id: draft.id, deletedAt: draft.deletedAt } : draft;
  const file = await addFile(`draft-${draft.id}`, props, new Blob([JSON.stringify({ format: 1, draft: content })], { type: 'application/json' }));
  remote.drafts.set(draft.id, [...(remote.drafts.get(draft.id) ?? []), file]);
  note(draft.id, draft.rev);
  return file;
}

/* ---------- 受け取る ---------- */
async function fetchDraft(file) {
  const local = await getDraft(file.props.draft);
  if (local?.rev === file.props.version) return local;
  const { format, draft } = await (await readFile(file.id)).json();
  if (format !== 1) throw new DriveError('old', '新しい版のアプリで保存された下書き');
  if (!draft?.deletedAt && !Array.isArray(draft?.body)) throw new DriveError('other', '下書きの形が正しくありません');
  return { ...draft, id: file.props.draft, rev: file.props.version };
}

async function fetchImages(draft, remote) {
  for (const id of imagesOf(draft)) {
    const file = remote.images.get(id);
    if (!file || await getImage(id)) continue;
    const blob = await (await readFile(file.id)).blob();
    await putImage({
      id, blob, width: Number(file.props.width), height: Number(file.props.height), createdAt: Date.now(),
    });
  }
}

/* 1つの下書きをそろえる。端末内を変えたら、その下書きの id を changed に入れる */
async function settleDraft(id, remote, changed) {
  const files = remote.drafts.get(id);
  const { base, seen = [] } = readNotes()[id] ?? {};
  const parents = files.filter(({ props }) => props.parent !== props.version).map((file) => file.props.parent);
  const old = new Set([...parents, ...seen.filter((version) => version !== base)]);
  let heads = files.filter((file) => !old.has(file.props.version));
  if (!heads.length) return false;
  const local = await getDraft(id);
  const useless = files.filter((file) => old.has(file.props.version));

  // 送信のやり直しで、同じ版が2つ置かれることがある。どの端末でも同じ方を残す
  heads.sort((a, b) => (a.id < b.id ? -1 : 1));
  heads = heads.filter((file, index) => {
    const first = heads.findIndex((other) => other.props.version === file.props.version) === index;
    if (!first) useless.push(file);
    return first;
  });

  let winner = heads[0];
  let content = null;
  if (heads.length > 1) {
    const edited = heads.filter((file) => !file.props.deleted); // 片方で削除、片方で編集なら、編集した方を残す
    const candidates = [];
    for (const file of edited.length ? edited : heads) candidates.push({ file, draft: await fetchDraft(file) });
    // どの端末で処理しても同じ結果になるように選ぶ
    candidates.sort((a, b) => (b.draft.updatedAt ?? 0) - (a.draft.updatedAt ?? 0)
      || (a.file.props.version < b.file.props.version ? -1 : 1));
    winner = candidates[0].file;
    content = candidates[0].draft;
    const kept = [content];
    for (const { file, draft } of candidates.slice(1)) {
      if (draft.deletedAt || kept.some((other) => sameContent(other, draft))) continue;
      kept.push(draft);
      const copyId = file.props.version; // 別の端末が同時に処理しても、同じ下書きになる
      if (remote.drafts.has(copyId)) continue;
      await fetchImages(draft, remote);
      const copy = { ...draft, id: copyId, rev: copyId, title: `${draft.title || '無題'}（別の端末で編集した分）` };
      if (await applyDraft(copy, null)) changed.set(copyId, 'copy');
      await sendDraft(await getDraft(copyId), remote);
    }
    useless.push(...heads.filter((file) => file !== winner));
  }

  const { version } = winner.props;
  let done = true;
  if ((local?.rev ?? null) !== version) {
    if (!local && winner.props.deleted) {
      note(id, version);
    } else {
      content ??= await fetchDraft(winner);
      await fetchImages(content, remote);
      const next = content.deletedAt ? { ...local, deletedAt: content.deletedAt, rev: version } : content;
      done = await applyDraft(next, local?.rev ?? null); // 処理中に端末側で編集されていたら、次の回に回す
      if (done) {
        note(id, version);
        changed.set(id, 'update');
      }
    }
  } else {
    note(id, version);
  }
  // 残す版と別の下書きが Drive に届いたあとで、いらなくなった版を消す
  if (done) for (const file of useless) await removeFile(file.id);
  return done;
}

/* ---------- 全体 ---------- */
async function runSync(changed) {
  let remote = sort(await listFiles());
  const sent = [];
  for (const draft of await allDrafts()) {
    const files = remote.drafts.get(draft.id);
    if (files?.some((file) => file.props.version === draft.rev)) { note(draft.id, draft.rev); continue; }
    const { base, seen = [] } = readNotes()[draft.id] ?? {};
    if (draft.deletedAt && !files) continue; // Drive に一度も置いていない、またはもうないもの
    // 端末側は変わっていない。ただし Drive に古い版しか見当たらないなら、置き直す
    if (draft.rev === base && files?.some((file) => !seen.includes(file.props.version))) continue;
    sent.push(await sendDraft(draft, remote));
  }
  if (sent.length) { // 送っているあいだに別の端末が置いた分も見る。今送った分は一覧に遅れて載ることがあるので足す
    const files = await listFiles();
    const known = new Set(files.map((file) => file.id));
    remote = sort([...files, ...sent.filter((file) => !known.has(file.id))]);
  }

  let complete = true;
  for (const id of [...remote.drafts.keys()]) {
    try {
      if (!await settleDraft(id, remote, changed)) complete = false;
    } catch (error) {
      if (error.kind !== 'gone') throw error; // 読む直前に別の端末が新しい版へ替えた。次の回で追いつく
      complete = false;
    }
  }

  if (complete) { // どの下書きでも使われていない画像を片付ける。送っている途中の画像を消さないよう1週間待つ
    const used = new Set((await allDrafts()).flatMap(imagesOf));
    for (const [id, file] of remote.images) {
      if (!used.has(id) && Date.parse(file.createdTime) < Date.now() - IMAGE_LIMIT) await removeFile(file.id);
    }
  }
  return complete;
}

/* 戻り値：{ ran, complete, changed }。ran が false なら、別のタブが同期している */
export async function sync() {
  if (!hasToken()) throw new DriveError('login', 'ログインの期限切れ');
  const changed = new Map();
  const work = async (lock) => (lock === null
    ? { ran: false, complete: false, changed }
    : { ran: true, complete: await runSync(changed), changed });
  try {
    return await (navigator.locks ? navigator.locks.request('note-editor-sync', { ifAvailable: true }, work) : work());
  } catch (error) {
    error.changed = changed; // 途中まで取り込んだ分も画面に反映する
    throw error;
  }
}

/* まだ Drive に届いていない編集があるか */
export async function hasUnsent() {
  const notes = readNotes();
  return (await allDrafts()).some((draft) => draft.rev !== notes[draft.id]?.base && !(draft.deletedAt && !notes[draft.id]));
}
