'use strict';

const $ = (selector) => document.querySelector(selector);
const app = $('#app');
const title = $('#title');
const toolbar = $('#toolbar');
const bodyBox = $('#body');

const quill = new Quill(bodyBox, {
  placeholder: '本文を書く',
  formats: ['header', 'bold', 'blockquote'],
  modules: { toolbar: false, history: { delay: 800, userOnly: true } },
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
const buttons = [...toolbar.querySelectorAll('button')];

function updateToolbar() {
  const range = bodyActive ? quill.getSelection() : null;
  const formats = range ? quill.getFormat(range) : {};
  for (const button of buttons) {
    button.setAttribute('aria-disabled', String(!bodyActive));
    const { format, value } = button.dataset;
    if (format) {
      const on = value ? formats[format] === Number(value) : Boolean(formats[format]);
      button.setAttribute('aria-pressed', String(on));
    }
  }
}

function press(button) {
  quill.focus();
  const { action, format, value } = button.dataset;
  if (action) {
    quill.history[action]();
  } else {
    const current = quill.getFormat()[format];
    const next = value ? Number(value) : true;
    // 書式の変更だけを1回で元に戻せるように、前後の入力と区切る
    quill.history.cutoff();
    quill.format(format, current === next ? false : next, 'user');
    quill.history.cutoff();
  }
  updateToolbar();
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
quill.on('editor-change', updateToolbar);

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

fitViewport();
growTitle();
updateToolbar();
