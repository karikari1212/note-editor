/* 編集画面：入力、ツールバー、ショートカット */
import { storeImage } from './images.js';

const $ = (selector) => document.querySelector(selector);
const app = $('#app');
const title = $('#title');
const toolbar = $('#toolbar');
const bodyBox = $('#body');
const scroller = $('#scroller');
const picker = $('#picker');

/* 区切り線 */
const BlockEmbed = Quill.import('blots/block/embed');
class Divider extends BlockEmbed {
  static blotName = 'divider';
  static tagName = 'hr';
}
Quill.register({ 'formats/divider': Divider });
const Delta = Quill.import('delta');

export const quill = new Quill(bodyBox, {
  placeholder: '本文を書く',
  formats: ['header', 'bold', 'strike', 'blockquote', 'list', 'indent', 'align', 'code-block', 'divider', 'image'],
  modules: {
    toolbar: false,
    history: { delay: 800, userOnly: true },
    // リストへの自動変換は下の Markdown 処理にまとめる（スマホではキー入力として届かないため）
    keyboard: { bindings: { 'list autofill': false } },
    // 貼り付けやドロップで入ってきた画像ファイル
    uploader: {
      mimetypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'],
      handler: (range, files) => { lastRange = range; addImages(files); },
    },
  },
});
const editor = quill.root;
editor.setAttribute('role', 'textbox');
editor.setAttribute('aria-multiline', 'true');
editor.setAttribute('aria-label', '本文');

/* ---------- キーボードを除いた表示領域に画面を合わせる ---------- */
const viewport = window.visualViewport;
function fitViewport() {
  if (!viewport || viewport.scale > 1.01) return; // 拡大表示中は動かさない
  app.style.setProperty('--top', `${viewport.offsetTop}px`);
  app.style.setProperty('--height', `${viewport.height}px`);
}
function onViewportResize() {
  fitViewport();
  // キーボードが出たあと、カーソルが隠れないようにする
  if (quill.hasFocus() && !composing) requestAnimationFrame(() => quill.scrollSelectionIntoView());
}
if (viewport) {
  viewport.addEventListener('resize', onViewportResize);
  viewport.addEventListener('scroll', fitViewport);
}

/* ---------- 日本語の変換中かどうか ---------- */
let composing = false;
let pending = null;
editor.addEventListener('compositionstart', () => {
  composing = true;
  bodyBox.classList.add('composing');
});
editor.addEventListener('compositionend', () => {
  composing = false;
  // Quill が確定した文字を取り込んでから続きを行う
  setTimeout(() => {
    if (!composing) bodyBox.classList.remove('composing');
    const action = pending;
    pending = null;
    if (action) action();
  });
});

/* 変換中にボタンが押されたら、先に文字を確定させてから書式を変える */
function afterComposition(action) {
  if (!composing) return action();
  pending = action;
  editor.blur();
  editor.focus({ preventScroll: true });
}

/* ---------- ツールバー ---------- */
let bodyActive = false; // 最後に触ったのが本文か
let lastRange = null; // 本文で最後にカーソルがあった場所
const buttons = [...toolbar.querySelectorAll('button')];

function updateToolbar() {
  const range = bodyActive ? quill.getSelection() : null;
  const formats = range ? quill.getFormat(range) : {};
  const imageSelected = Boolean(range && selectedImage(range));
  for (const button of buttons) {
    if (button.dataset.action === 'image') { button.hidden = imageSelected; continue; }
    if (button.dataset.action === 'remove-image') { button.hidden = !imageSelected; continue; }
    button.setAttribute('aria-disabled', String(!bodyActive));
    const { format, value } = button.dataset;
    if (format) {
      const on = value ? formats[format] === Number(value) : Boolean(formats[format]);
      button.setAttribute('aria-pressed', String(on));
    }
  }
}

/* 書式の変更だけを1回で元に戻せるように、前後の入力と区切る */
function asOneStep(change) {
  quill.history.cutoff();
  change();
  // 階層はリスト専用。リストでなくなったら字下げを残さない
  const { list, indent } = quill.getFormat();
  if (indent && !list) quill.format('indent', false, 'user');
  quill.history.cutoff();
  updateToolbar();
}

function toggle(format, value = true) {
  const current = quill.getFormat()[format];
  asOneStep(() => quill.format(format, current === value ? false : value, 'user'));
}

function press(button) {
  const { action, format, value } = button.dataset;
  if (action === 'image') {
    picker.click();
    return;
  }
  quill.focus();
  if (action === 'remove-image') {
    const range = quill.getSelection();
    if (range && selectedImage(range)) asOneStep(() => quill.deleteText(range.index, 1, 'user'));
    return;
  }
  if (action) {
    quill.history[action]();
    updateToolbar();
  } else {
    toggle(format, value ? Number(value) : true);
  }
}

// ボタンに触れてもフォーカスを移さず、キーボードを閉じさせない
for (const type of ['pointerdown', 'mousedown']) {
  toolbar.addEventListener(type, (event) => event.preventDefault());
}
toolbar.addEventListener('click', (event) => {
  const button = event.target.closest('button');
  if (!button || button.getAttribute('aria-disabled') === 'true') return;
  afterComposition(() => press(button));
});

editor.addEventListener('focus', () => { bodyActive = true; updateToolbar(); });
quill.on('editor-change', () => {
  const range = quill.getSelection();
  if (range) {
    lastRange = range;
    if (quill.hasFocus()) bodyActive = true;
  }
  updateToolbar();
});

/* ---------- 画像 ---------- */
function selectedImage(range) {
  return range.length === 1 && quill.getContents(range.index, 1).ops[0]?.insert?.image;
}

let notify = () => {};
let generation = 0; // 下書きを開くたびに増える

export async function addImages(files) {
  const opened = generation;
  let failed = 0;
  for (const file of files) {
    let image = null;
    try {
      image = await storeImage(file);
    } catch (error) {
      console.error(error);
      failed += 1;
    }
    if (opened !== generation) return; // 処理中に別の下書きへ移った
    if (!image) continue;
    const end = quill.getLength() - 1;
    const index = lastRange ? Math.min(lastRange.index + lastRange.length, end) : end;
    asOneStep(() => {
      quill.insertEmbed(index, 'image', image, 'user');
      quill.setSelection(index + 1, 0, 'user');
    });
    quill.scrollSelectionIntoView();
  }
  if (failed) notify(`${failed}枚の画像を追加できませんでした。対応していない形式か、端末の空き容量が足りない可能性があります。`);
}

picker.addEventListener('change', () => {
  const files = [...picker.files];
  picker.value = '';
  addImages(files);
});

// 画像に触れたら選択し、ツールバーの「画像を削除」や Backspace で消せるようにする
editor.addEventListener('click', (event) => {
  if (event.target.tagName !== 'IMG') return;
  const blot = Quill.find(event.target);
  if (blot) quill.setSelection(quill.getIndex(blot), 1, 'user');
});

/* ---------- キーボードショートカット（note に合わせる） ---------- */
function toParagraph() {
  asOneStep(() => {
    // 付いていない書式を外すと、空の操作が直前の履歴と混ざるので避ける
    const current = quill.getFormat();
    for (const format of ['header', 'blockquote', 'list', 'code-block']) {
      if (current[format]) quill.format(format, false, 'user');
    }
  });
}
function changeIndent(step) {
  if (quill.getFormat().list) asOneStep(() => quill.format('indent', step, 'user'));
}

// 数字と英字は配列に左右されない code、記号は日本語配列でも合うように key で見る
function findShortcut({ code, key, altKey, shiftKey }) {
  if (altKey && !shiftKey) {
    if (key === '\\' || key === '¥' || code === 'IntlYen') return () => toggle('code-block');
    return {
      Digit1: toParagraph, // note は 0 だが、本人の希望で 1
      Digit2: () => toggle('header', 2),
      Digit3: () => toggle('header', 3),
    }[code];
  }
  if (shiftKey && !altKey) {
    return {
      Period: () => toggle('blockquote'),
      KeyX: () => toggle('strike'),
      KeyE: () => asOneStep(() => quill.format('align', 'center', 'user')),
      KeyL: () => asOneStep(() => quill.format('align', false, 'user')),
      Digit7: () => toggle('list', 'ordered'),
      Digit8: () => toggle('list', 'bullet'),
    }[code];
  }
  if (!altKey && !shiftKey) {
    if (key === ']') return () => changeIndent('+1');
    if (key === '[') return () => changeIndent('-1');
    if (code === 'KeyY') return () => { quill.history.redo(); updateToolbar(); };
  }
  return undefined;
}

editor.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.isComposing) return;
  const run = findShortcut(event);
  if (!run) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  run();
}, true);

/* ---------- Markdown の記号で書式を付ける（note に合わせる） ---------- */
const LINE_MARKS = {
  '## ': ['header', 2],
  '### ': ['header', 3],
  '> ': ['blockquote', true],
  '- ': ['list', 'bullet'],
  '1. ': ['list', 'ordered'],
  '```': ['code-block', true],
};
const INLINE_MARK = /(\*\*|__|~~)(?!\s)((?:(?!\1).)+)(?<!\s)\1 $/;

function applyMarkdown() {
  const range = quill.getSelection();
  if (!range || range.length) return;
  const [line] = quill.getLine(range.index);
  if (!line || quill.getFormat(range)['code-block']) return;
  const start = quill.getIndex(line);
  const before = quill.getText(start, range.index - start);

  if (LINE_MARKS[before]) {
    const [format, value] = LINE_MARKS[before];
    asOneStep(() => {
      quill.deleteText(start, before.length, 'user');
      quill.formatLine(start, 1, format, value, 'user');
      quill.setSelection(start, 0, 'user');
    });
    return;
  }
  if (before === '---' && line.length() === 4) {
    asOneStep(() => {
      quill.updateContents(new Delta().retain(start).delete(3).insert({ divider: true }), 'user');
      quill.setSelection(start + 1, 0, 'user');
    });
    return;
  }
  const match = before.match(INLINE_MARK);
  if (match) {
    const [, mark, text] = match;
    const format = mark === '~~' ? 'strike' : 'bold';
    const from = start + match.index;
    asOneStep(() => {
      quill.updateContents(
        new Delta().retain(from).delete(2).retain(text.length, { [format]: true }).delete(3),
        'user',
      );
      quill.setSelection(from + text.length, 0, 'user');
      quill.format(format, false, 'user'); // 続きは普通の文字で書く
    });
  }
}

quill.on('text-change', (delta, _old, source) => {
  // 「元に戻す」で記号が戻ったときは、もう一度変換しない
  if (source !== 'user' || quill.history.ignoreChange) return;
  const typed = delta.ops.find((op) => typeof op.insert === 'string')?.insert;
  if (typed && !typed.includes('\n') && /[ \-`]$/.test(typed)) queueMicrotask(applyMarkdown);
});

/* ---------- タイトル ---------- */
function growTitle() {
  title.style.height = 'auto';
  title.style.height = `${title.scrollHeight}px`;
}
title.addEventListener('focus', () => { bodyActive = false; updateToolbar(); });
title.addEventListener('input', (event) => {
  if (!event.isComposing && /[\r\n]/.test(title.value)) title.value = title.value.replace(/[\r\n]+/g, ' ');
  growTitle();
});
title.addEventListener('keydown', (event) => {
  // 変換を確定する Enter（keyCode 229）では移動しない
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  quill.setSelection(0, 0, 'user');
});
window.addEventListener('resize', growTitle);

/* ---------- 下書きの管理（app.js）とのやり取り ---------- */
export function setNotifier(callback) { notify = callback; }

export function onEdit(callback) {
  title.addEventListener('input', callback);
  quill.on('text-change', (_delta, _old, source) => { if (source === 'user') callback(); });
}

export const isComposing = () => composing;

/* 変換中の文字を確定させ、本文に取り込まれるのを待つ */
export async function settle() {
  if (composing) editor.blur();
  await new Promise((resolve) => { setTimeout(resolve); });
}

export function readDraft() {
  const body = quill.getContents().ops;
  const text = quill.getText().replace(/\s+/g, ' ').trim();
  const hasObject = body.some((op) => typeof op.insert === 'object');
  return {
    title: title.value.trim(),
    body,
    preview: text.slice(0, 140) || (body.some((op) => op.insert?.image) ? '（画像）' : ''),
    empty: !title.value.trim() && !text && !hasObject,
  };
}

/* 画面に出してから呼ぶ（タイトル欄の高さを測るため） */
export function showDraft(draft, { keepPlace = false } = {}) {
  const range = keepPlace ? quill.getSelection() : null;
  const top = keepPlace ? scroller.scrollTop : 0;
  generation += 1;
  title.value = draft.title;
  growTitle();
  quill.setContents(draft.body, 'api');
  quill.history.clear();
  lastRange = null;
  if (range) {
    quill.setSelection(range, 'api');
  } else if (!keepPlace) {
    bodyActive = false;
  }
  scroller.scrollTop = top;
  updateToolbar();
}

export function focusTitle() { title.focus(); }
export function setTitle(text) { title.value = text; growTitle(); }

fitViewport();
updateToolbar();
