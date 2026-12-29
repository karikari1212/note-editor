/* 端末内の保存（IndexedDB）。下書きと画像を別々に持つ */
let opening = null;

function openDatabase() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('note-editor', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts', { keyPath: 'id' });
      request.result.createObjectStore('images', { keyPath: 'id' });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => { opening = null; };
      db.onversionchange = () => { db.close(); opening = null; };
      resolve(db);
    };
  }).catch((error) => { opening = null; throw error; });
  return opening;
}

/* 書き込みが端末に確定してから完了とする */
async function run(stores, mode, work) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error('保存が中断されました'));
    work(tx, (value) => { result = value; });
  });
}

export const newId = () => crypto.randomUUID();

/* ---------- 下書き ---------- */
/* 削除の印だけになったものも含む */
export function allDrafts() {
  return run('drafts', 'readonly', (tx, done) => {
    tx.objectStore('drafts').getAll().onsuccess = (event) => done(event.target.result);
  });
}

export async function listDrafts() {
  return (await allDrafts()).filter((draft) => !draft.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getDraft(id) {
  return run('drafts', 'readonly', (tx, done) => {
    tx.objectStore('drafts').get(id).onsuccess = (event) => done(event.target.result);
  });
}

/* baseRev は編集を始めたときの版。その後に別の画面で保存されていたら、上書きせず別の下書きとして残す */
export function saveDraft(draft, baseRev) {
  return run('drafts', 'readwrite', (tx, done) => {
    const store = tx.objectStore('drafts');
    store.get(draft.id).onsuccess = (event) => {
      const stored = event.target.result;
      const clash = Boolean(stored && !stored.deletedAt && stored.rev !== baseRev);
      const next = { ...draft, rev: newId(), updatedAt: Date.now() };
      if (clash) {
        next.id = newId();
        next.createdAt = next.updatedAt;
        next.title = `${draft.title || '無題'}（別の画面で編集した分）`;
      }
      store.put(next);
      done({ draft: next, clash });
    };
  });
}

/* 別の端末から届いた版を入れる。端末内の版が expectedRev から変わっていたら、入れずに false を返す */
export function applyDraft(draft, expectedRev) {
  return run('drafts', 'readwrite', (tx, done) => {
    const store = tx.objectStore('drafts');
    store.get(draft.id).onsuccess = (event) => {
      const same = (event.target.result?.rev ?? null) === expectedRev;
      if (same) store.put(draft);
      done(same);
    };
  });
}

export function setDeleted(id, deleted) {
  return run('drafts', 'readwrite', (tx) => {
    const store = tx.objectStore('drafts');
    store.get(id).onsuccess = (event) => {
      const draft = event.target.result;
      if (!draft) return;
      if (deleted) draft.deletedAt = Date.now();
      else delete draft.deletedAt;
      draft.rev = newId();
      store.put(draft);
    };
  });
}

/* ---------- 画像 ---------- */
export function putImage(image) {
  return run('images', 'readwrite', (tx) => { tx.objectStore('images').put(image); });
}

export function getImage(id) {
  return run('images', 'readonly', (tx, done) => {
    tx.objectStore('images').get(id).onsuccess = (event) => done(event.target.result);
  });
}

/* 削除から時間がたった下書きの中身と、どの下書きでも使われていない画像を片付ける */
export function cleanUp() {
  const now = Date.now();
  const draftLimit = now - 10 * 60 * 1000;
  const imageLimit = now - 24 * 60 * 60 * 1000;
  return run(['drafts', 'images'], 'readwrite', (tx) => {
    const drafts = tx.objectStore('drafts');
    const images = tx.objectStore('images');
    drafts.getAll().onsuccess = (event) => {
      const used = new Set();
      for (const draft of event.target.result) {
        if (draft.deletedAt && draft.deletedAt < draftLimit) {
          // 削除したことを別の端末にも伝えられるよう、印だけ残す
          if (draft.body.length || draft.title) drafts.put({ id: draft.id, rev: draft.rev, deletedAt: draft.deletedAt, title: '', body: [] });
          continue;
        }
        for (const op of draft.body) if (op.insert?.image) used.add(op.insert.image.id);
      }
      images.openCursor().onsuccess = ({ target }) => {
        const cursor = target.result;
        if (!cursor) return;
        if (!used.has(cursor.key) && cursor.value.createdAt < imageLimit) cursor.delete();
        cursor.continue();
      };
    };
  });
}
