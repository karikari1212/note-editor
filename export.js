/* 書き出し：TXT、Word、PDF（印刷画面から保存） */
import { getImage } from './storage.js';

/* ---------- 本文を行の並びに直す ---------- */
const roman = (n) => {
  const table = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
  let rest = n;
  let text = '';
  for (const [value, mark] of table) while (rest >= value) { text += mark; rest -= value; }
  return text;
};
const letters = (n) => (n > 26 ? letters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(97 + ((n - 1) % 26));
const LEVEL_FORMATS = [
  { name: 'decimal', write: String },
  { name: 'lowerLetter', write: letters },
  { name: 'lowerRoman', write: roman },
];

/* 番号の数え方は画面の表示に合わせる：段落か見出しで最初から、上の階層の項目が来たら下の階層も最初から */
function numberLines(lines) {
  let counts = [];
  let runs = [];
  let lastRun = -1;
  for (const line of lines) {
    if (line.type === 'list') {
      counts.length = Math.min(counts.length, line.level + 1);
      runs.length = Math.min(runs.length, line.level + 1);
      if (line.ordered) {
        if (!counts[line.level]) runs[line.level] = (lastRun += 1);
        counts[line.level] = (counts[line.level] ?? 0) + 1;
        line.number = counts[line.level];
        line.run = runs[line.level];
      }
    } else if (line.type === 'text' || line.type === 'heading') {
      counts = [];
      runs = [];
    }
  }
  return lines;
}

function describe(parts, attributes = {}) {
  const line = { type: 'text', parts, align: attributes.align };
  if (attributes.header) Object.assign(line, { type: 'heading', depth: attributes.header });
  else if (attributes.blockquote) line.type = 'quote';
  else if (attributes['code-block']) line.type = 'code';
  else if (attributes.list) {
    Object.assign(line, { type: 'list', ordered: attributes.list === 'ordered', level: attributes.indent ?? 0 });
  }
  return line;
}

export function toLines(body) {
  const lines = [];
  let parts = [];
  for (const { insert, attributes } of body) {
    if (typeof insert !== 'string') {
      if (insert.image) lines.push({ type: 'image', image: insert.image });
      else if (insert.divider) lines.push({ type: 'divider' });
      continue;
    }
    insert.split('\n').forEach((text, index) => {
      if (index > 0) { // 行の書式は、行末の改行に付いている
        lines.push(describe(parts, attributes));
        parts = [];
      }
      if (text) parts.push({ text, bold: Boolean(attributes?.bold), strike: Boolean(attributes?.strike) });
    });
  }
  // 画像や区切り線で終わる文章には、編集用の空行が必ず付くので除く
  const last = lines.at(-1);
  if (last?.type === 'text' && !last.parts.length) lines.pop();
  return numberLines(lines);
}

/* ---------- 保存 ---------- */
export function fileName(title) {
  const safe = Array.from(title.replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')).slice(0, 80).join('')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!safe) return '無題';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? `_${safe}` : safe;
}

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  return name;
}

/* ---------- TXT ---------- */
export function makeText({ title, body }) {
  const lines = toLines(body).filter((line) => line.type !== 'image').map((line) => {
    if (line.type === 'divider') return '----------';
    const text = line.parts.map((part) => part.text).join('');
    if (line.type !== 'list') return text;
    const mark = line.ordered ? `${LEVEL_FORMATS[line.level % 3].write(line.number)}. ` : '・';
    return '　'.repeat(line.level) + mark + text;
  });
  if (title) lines.unshift(title, '');
  return `${lines.join('\r\n')}\r\n`;
}

export function exportText(draft) {
  return download(new Blob([makeText(draft)], { type: 'text/plain;charset=utf-8' }), `${fileName(draft.title)}.txt`);
}

/* ---------- Word ---------- */
let loading = null;
function loadDocx() { // 大きい部品なので、使うときに初めて読み込む
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'vendor/docx.iife.js';
    script.onload = () => resolve(globalThis.docx);
    script.onerror = () => { loading = null; script.remove(); reject(new Error('Word用の部品を読み込めませんでした')); };
    document.head.append(script);
  });
  return loading;
}

const MAX_WIDTH = 600; // A4 で余白 25mm のときの本文の幅（96dpi）
const MAX_HEIGHT = 860;
const cleanText = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');

export async function makeWord({ title, body }) {
  const d = await loadDocx();
  const lines = toLines(body);
  const gothic = { ascii: 'Yu Gothic', hAnsi: 'Yu Gothic', eastAsia: 'Yu Gothic', cs: 'Yu Gothic' };
  const mono = { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: 'Yu Gothic', cs: 'Consolas' };
  const line = (color) => ({ style: d.BorderStyle.SINGLE, size: 6, space: 8, color });
  const levels = (mark) => Array.from({ length: 9 }, (_, level) => ({
    level,
    ...mark(level),
    alignment: d.AlignmentType.LEFT,
    style: { paragraph: { indent: { left: 420 * (level + 1), hanging: 420 } } },
  }));
  const runCount = Math.max(-1, ...lines.map((item) => item.run ?? -1)) + 1;
  let missing = 0;

  const children = title
    ? [new d.Paragraph({ heading: d.HeadingLevel.TITLE, children: [new d.TextRun(cleanText(title))] })]
    : [];
  for (const [index, item] of lines.entries()) {
    if (item.type === 'divider') {
      children.push(new d.Paragraph({ border: { bottom: line('BFBFBF') }, spacing: { after: 240 } }));
      continue;
    }
    if (item.type === 'image') {
      const stored = await getImage(item.image.id);
      if (!stored) { missing += 1; continue; }
      const scale = Math.min(1, MAX_WIDTH / stored.width, MAX_HEIGHT / stored.height);
      children.push(new d.Paragraph({
        alignment: d.AlignmentType.CENTER,
        spacing: { before: 120, after: 120 },
        children: [new d.ImageRun({
          type: stored.blob.type === 'image/png' ? 'png' : 'jpg',
          data: await stored.blob.arrayBuffer(),
          transformation: {
            width: Math.max(1, Math.round(stored.width * scale)),
            height: Math.max(1, Math.round(stored.height * scale)),
          },
        })],
      }));
      continue;
    }
    const options = {
      children: item.parts.map((part) => new d.TextRun({
        text: cleanText(part.text),
        bold: part.bold || undefined,
        strike: part.strike || undefined,
        font: item.type === 'code' ? mono : undefined,
      })),
    };
    if (item.align === 'center') options.alignment = d.AlignmentType.CENTER;
    if (item.type === 'heading') {
      options.heading = item.depth === 2 ? d.HeadingLevel.HEADING_1 : d.HeadingLevel.HEADING_2;
    }
    if (item.type === 'quote') {
      options.indent = { left: 360 };
      options.border = { left: line('8C8C8C') };
    }
    if (item.type === 'code') {
      options.shading = { type: d.ShadingType.CLEAR, color: 'auto', fill: 'EEF0F2' };
      options.spacing = { after: lines[index + 1]?.type === 'code' ? 0 : 160 };
    }
    if (item.type === 'list') {
      options.numbering = { reference: item.ordered ? `numbers-${item.run}` : 'bullets', level: Math.min(item.level, 8) };
      options.spacing = { after: 60 };
    }
    children.push(new d.Paragraph(options));
  }

  const heading = (size, before) => ({
    run: { font: gothic, size, bold: true, color: '222222' },
    paragraph: { spacing: { before, after: 120 }, keepNext: true },
  });
  const file = new d.Document({
    title: cleanText(title) || '無題',
    creator: '',
    styles: {
      default: {
        document: {
          run: { font: gothic, size: 21, language: { value: 'en-US', eastAsia: 'ja-JP' } },
          paragraph: { spacing: { after: 160, line: 340 } },
        },
        title: heading(36, 0),
        heading1: heading(28, 360),
        heading2: heading(24, 280),
      },
    },
    numbering: {
      config: [
        { reference: 'bullets', levels: levels(() => ({ format: d.LevelFormat.BULLET, text: '•' })) },
        ...Array.from({ length: runCount }, (_, run) => ({
          reference: `numbers-${run}`,
          levels: levels((level) => ({ format: LEVEL_FORMATS[level % 3].name, text: `%${level + 1}.` })),
        })),
      ],
    },
    sections: [{
      properties: {
        page: { size: { width: 11906, height: 16838 }, margin: { top: 1418, right: 1418, bottom: 1418, left: 1418 } },
      },
      children: children.length ? children : [new d.Paragraph({})],
    }],
  });
  return { blob: await d.Packer.toBlob(file), missing };
}

export async function exportWord(draft) {
  const { blob, missing } = await makeWord(draft);
  return { name: download(blob, `${fileName(draft.title)}.docx`), missing };
}

/* ---------- PDF ---------- */
export async function printDraft() {
  // 画像が出そろってから印刷画面を開く
  await Promise.all([...document.querySelectorAll('#body img')].map((image) => image.decode().catch(() => {})));
  window.print();
}
