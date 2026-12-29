/* Google Drive との通信。アプリ専用の領域（appDataFolder）だけを使い、ほかのファイルには触れない */
import { CLIENT_ID } from './config.js';

const API = 'https://www.googleapis.com';
const LOGIN = 'https://accounts.google.com/o/oauth2/v2/auth';
const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const TOKEN_KEY = 'note-editor-token';
const LOGIN_KEY = 'note-editor-login';

export const configured = Boolean(CLIENT_ID);

export class DriveError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; } // kind: login / full / gone / busy / other
}

/* ---------- ログイン ---------- */
export function hasToken() {
  return (JSON.parse(localStorage.getItem(TOKEN_KEY) ?? 'null')?.until ?? 0) > Date.now();
}
export const forgetToken = () => localStorage.removeItem(TOKEN_KEY);

/* Google の画面へ移る。終わるとこのページに戻ってくる */
export function login() {
  const state = crypto.randomUUID();
  localStorage.setItem(LOGIN_KEY, JSON.stringify({ state, hash: location.hash, until: Date.now() + 15 * 60 * 1000 }));
  location.assign(`${LOGIN}?${new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: new URL('./', location.href).href,
    response_type: 'token',
    scope: SCOPE,
    state,
  })}`);
}

/* Google から戻ってきたときの処理。戻り値：null（関係ない）/ 'ok' / 'denied' / 'failed' */
export function finishLogin() {
  const result = new URLSearchParams(location.hash.slice(1));
  if (!result.has('state')) return null;
  const started = JSON.parse(localStorage.getItem(LOGIN_KEY) ?? 'null');
  localStorage.removeItem(LOGIN_KEY);
  history.replaceState(null, '', started?.hash || '#'); // 鍵を URL と履歴に残さない
  if (!started || started.state !== result.get('state') || started.until < Date.now()) return 'failed';
  if (result.get('error')) return result.get('error') === 'access_denied' ? 'denied' : 'failed';
  const token = result.get('access_token');
  if (!token || !(result.get('scope') ?? '').split(' ').includes(SCOPE)) return 'denied';
  const seconds = Number(result.get('expires_in')) || 3600;
  localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, until: Date.now() + (seconds - 60) * 1000 }));
  return 'ok';
}

/* ---------- 通信 ---------- */
async function call(path, options = {}, patience = 30000) {
  if (!hasToken()) throw new DriveError('login', 'ログインの期限切れ');
  const { token } = JSON.parse(localStorage.getItem(TOKEN_KEY));
  const response = await fetch(path.startsWith('https:') ? path : API + path, {
    ...options,
    headers: { ...options.headers, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(patience),
  });
  if (response.ok) return response;
  const detail = await response.text().catch(() => '');
  if (response.status === 401) { forgetToken(); throw new DriveError('login', detail); }
  if (response.status === 404) throw new DriveError('gone', detail);
  if (/storageQuotaExceeded/.test(detail)) throw new DriveError('full', detail);
  if (response.status === 429 || response.status >= 500 || /rateLimitExceeded/i.test(detail)) throw new DriveError('busy', detail);
  throw new DriveError('other', `${response.status} ${detail}`);
}

/* 全ファイルの一覧。[{ id, createdTime, props }] */
export async function listFiles() {
  const files = [];
  let pageToken = '';
  do {
    const query = new URLSearchParams({
      spaces: 'appDataFolder', pageSize: '1000', fields: 'nextPageToken,files(id,createdTime,appProperties)',
    });
    if (pageToken) query.set('pageToken', pageToken);
    const page = await (await call(`/drive/v3/files?${query}`)).json();
    for (const { id, createdTime, appProperties } of page.files) files.push({ id, createdTime, props: appProperties ?? {} });
    pageToken = page.nextPageToken;
  } while (pageToken);
  return files;
}

export const readFile = (id) => call(`/drive/v3/files/${encodeURIComponent(id)}?alt=media`, {}, 120000);

export async function removeFile(id) {
  try {
    await call(`/drive/v3/files/${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (error) {
    if (error.kind !== 'gone') throw error; // もう消えているなら目的は済んでいる
  }
}

export async function addFile(name, props, blob) {
  const about = JSON.stringify({ name, parents: ['appDataFolder'], appProperties: props });
  const type = blob.type || 'application/octet-stream';
  let response;
  if (blob.size > 4 * 1024 * 1024) { // 1回で送れる上限（5MB）に近いものは、送り先を先にもらう
    const start = await call('/upload/drive/v3/files?uploadType=resumable&fields=id,createdTime', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type },
      body: about,
    });
    response = await call(start.headers.get('Location'), { method: 'PUT', headers: { 'Content-Type': type }, body: blob }, 180000);
  } else {
    const mark = `note-editor-${crypto.randomUUID()}`;
    response = await call('/upload/drive/v3/files?uploadType=multipart&fields=id,createdTime', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${mark}` },
      body: new Blob([
        `--${mark}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${about}\r\n--${mark}\r\nContent-Type: ${type}\r\n\r\n`,
        blob, `\r\n--${mark}--`,
      ]),
    }, 120000);
  }
  const { id, createdTime } = await response.json();
  return { id, createdTime, props };
}
