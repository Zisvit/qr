#!/usr/bin/env node
'use strict';

/**
 * qr.js — терминальный генератор QR-кодов.
 *
 * Особенности:
 *  • содержимое запрашивается интерактивно (или берётся из аргумента/stdin);
 *  • при запуске без аргументов — меню: сканировать камерой или создать;
 *  • режим кодирования распределяется автоматически: numeric/alpha/byte
 *    (+ kanji при --sjis), с показом получившихся сегментов;
 *  • ручной режим через --mode numeric|alphanumeric|byte|kanji;
 *  • кастомизация: ECC, версия, маска, цвета, поля, масштаб, формат вывода.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');
const { spawnSync } = require('child_process');

// Спокойно переносим `... | head`: это не ошибка программы.
process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
  throw err;
});

const QRCode = require('./node_modules/qrcode');
const Mode = require('./node_modules/qrcode/lib/core/mode');
const Regex = require('./node_modules/qrcode/lib/core/regex');
const toSJIS = require('./node_modules/qrcode/helper/to-sjis');

// ---------------------------------------------------------------------------
// Константы
// ---------------------------------------------------------------------------

const MODES = {
  numeric: Mode.NUMERIC,
  alphanumeric: Mode.ALPHANUMERIC,
  byte: Mode.BYTE,
  kanji: Mode.KANJI,
};

const MODE_LABEL = {
  numeric: 'ЧИСЛОВОЙ',
  alphanumeric: 'БУКВЕННО-ЦИФРОВОЙ',
  byte: 'БАЙТОВЫЙ',
  kanji: 'КАНДЗИ',
  auto: 'АВТО',
};

const MODE_BY_BIT = { 1: 'numeric', 2: 'alphanumeric', 4: 'byte', 8: 'kanji' };
const EC_LEVELS = ['L', 'M', 'Q', 'H'];
const EC_HINT = { L: '~7%', M: '~15%', Q: '~25%', H: '~30%' };
const OUTPUT_TYPES = ['terminal', 'png', 'svg', 'txt'];
const EXT_TO_TYPE = { '.png': 'png', '.svg': 'svg', '.txt': 'txt', '.utf8': 'txt' };

// Готовые расцветки. dark/light — цвета модулей; gradient — плавный переход
// для тёмных модулей в терминале; cell/glyph меняют «форму» модулей.
const STYLES = [
  { id: 'classic', name: 'Классика', dark: '#000000', light: '#ffffff' },
  { id: 'slate', name: 'Графит', dark: '#1f2937', light: '#f3f4f6' },
  { id: 'ocean', name: 'Океан', dark: '#0c4a6e', light: '#e0f2fe' },
  { id: 'ice', name: 'Лёд', dark: '#075985', light: '#f0f9ff', cell: ' ' },
  { id: 'forest', name: 'Лес', dark: '#14532d', light: '#dcfce7' },
  { id: 'mint', name: 'Мята', dark: '#047857', light: '#ecfdf5' },
  { id: 'sunset', name: 'Закат', dark: '#7c2d12', light: '#ffedd5' },
  { id: 'gold', name: 'Золото', dark: '#78350f', light: '#fef3c7' },
  { id: 'candy', name: 'Конфета', dark: '#be185d', light: '#fce7f3' },
  { id: 'violet', name: 'Ультрафиолет', dark: '#4c1d95', light: '#ede9fe' },
  { id: 'neon', name: 'Неон', dark: '#22d3ee', light: '#0b0b15' },
  { id: 'matrix', name: 'Матрица', dark: '#22c55e', light: '#052e16' },
  {
    id: 'aurora', name: 'Аврора', dark: '#22d3ee', light: '#0b1020',
    gradient: ['#22d3ee', '#818cf8', '#f472b6'],
  },
  {
    id: 'flame', name: 'Пламя', dark: '#dc2626', light: '#fff7ed',
    gradient: ['#fbbf24', '#f97316', '#dc2626'],
  },
  {
    id: 'ink', name: 'Тушь', dark: '#0f172a', light: '#f8fafc',
    cell: '  ', glyph: '▓▓',
  },
];

function resolveStyle(value) {
  if (value === null || value === undefined) return null;
  const key = String(value).toLowerCase().trim();
  const found = STYLES.find((s) => s.id === key || s.name.toLowerCase() === key);
  if (!found) {
    throw new Error(`Неизвестный стиль "${value}". Список: --list-styles.`);
  }
  return found;
}

function styleSwatch(style, color) {
  if (!color) return `■■ ■■`;
  return `\x1b[48;2;${style.dark.slice(1).match(/../g).map((h) => parseInt(h, 16)).join(';')}m  ` +
    `\x1b[48;2;${style.light.slice(1).match(/../g).map((h) => parseInt(h, 16)).join(';')}m  \x1b[0m`;
}

function printStyles(color) {
  out(`\n${C.bold}Доступные стили${C.reset} (${STYLES.length}):\n\n`);
  STYLES.forEach((s, i) => {
    out(`  ${String(i + 1).padStart(2)}. ${styleSwatch(s, color)}  ` +
      `${C.bold}${s.name}${C.reset} ${C.dim}(${s.id})${C.reset}` +
      `${s.gradient ? `${C.cyan} · градиент${C.reset}` : ''}\n`);
  });
  out(`\n${C.dim}Выбор: --style <id> или -S (интерактивно, стрелками)${C.reset}\n\n`);
}

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
};

// Флаги ANSI хранятся в отдельном объекте, чтобы --no-color мог
// отключить их сразу и в служебных сообщениях, и в самом QR.
const C = Object.assign({}, ANSI);
function disableColors() {
  for (const key of Object.keys(C)) C[key] = '';
}

// --pager: буферизуем служебный вывод и прогоняем его через less, чтобы можно
// было листать результат стрелками/мышью, не выходя из программы.
let pagerChunks = null;
function out(text) {
  if (pagerChunks !== null) {
    pagerChunks.push(String(text));
    return true;
  }
  return process.stdout.write(text);
}

function runPager() {
  const chunks = pagerChunks;
  pagerChunks = null;
  const text = chunks.join('');
  if (!text) return;

  const parts = String(process.env.PAGER || 'less').trim().split(/\s+/).filter(Boolean);
  const cmd = parts.shift() || 'less';
  const args = parts.slice();
  if (cmd === 'less') {
    if (!args.includes('-R')) args.push('-R');  // ANSI-цвета
    if (!args.includes('-F')) args.push('-F');  // не держать пейджер для одного экрана
    if (!args.includes('-X')) args.push('-X');  // не переключать экран, сохранить scrollback
  }
  const res = spawnSync(cmd, args, { input: text, stdio: ['pipe', 'inherit', 'inherit'] });
  if (res.error) {
    if (res.error.code === 'ENOENT') {
      process.stderr.write(`${C.yellow}Пейджер "${cmd}" не найден — вывожу напрямую.${C.reset}\n`);
      process.stdout.write(text);
      return;
    }
    throw res.error;
  }
  if (res.status && res.status !== 0) {
    process.stderr.write(`${C.yellow}Пейджер "${cmd}" завершился с кодом ${res.status}.${C.reset}\n`);
  }
}

async function withPager(fn) {
  const nested = pagerChunks !== null;
  if (!nested) pagerChunks = [];
  try {
    return await fn();
  } finally {
    if (!nested && pagerChunks !== null) runPager();
  }
}

async function maybePager(cfg, fn) {
  return cfg.pager ? withPager(fn) : fn();
}

const HELP = `Использование:
  qr [ОПЦИИ] [ТЕКСТ]
  qr -m byte -e H -o qr.png "https://example.com"
  echo "привет" | qr --compact

Без аргументов в терминале появляется меню: 1 — сканировать QR камерой,
2 — создать QR. С текстом/из stdin меню не показывается.

ОПЦИИ КОДИРОВКИ:
  -m, --mode <auto|numeric|alphanumeric|byte|kanji>
        Режим кодирования. "auto" (по умолчанию) сама анализирует текст и
        распределяет его на оптимальные сегменты: числа -> латиница -> байты.
        Остальные значения включают ручное управление кодировкой.
      --sjis        Принудительно включить КАНДЗИ в авто-режиме.
      --no-sjis     Запретить КАНДЗИ в авто-режиме (numeric/alphanumeric/byte).
                    По умолчанию КАНДЗИ включается сам, если все символы есть
                    в таблице Shift-JIS (проверка sjisSafe).
      --eci <0..127> Метка ECI в потоке (26 = UTF-8). По умолчанию выключено.

КАСТОМИЗАЦИЯ QR:
  -e, --ec <L|M|Q|H>     Уровень коррекции ошибок (по умолчанию M)
  -v, --version <1..40>  Версия/размер QR; по умолчанию подбирается автоматически
      --mask <0..7>      Маска; по умолчанию подбирается автоматически
  -s, --scale <px>       Размер модуля в пикселях для PNG/SVG (по умолчанию 8)
      --margin <n>       Тихая зона в модулях (по умолчанию 4)
      --dark <#hex>      Цвет тёмных модулей (перекрывает стиль)
      --light <#hex>     Цвет светлых модулей (перекрывает стиль)
      --invert           Поменять тёмный и светлый цвета местами

СТИЛИ И РАСЦВЕТКИ:
      --style <id>       Готовая расцветка (id или название из --list-styles)
      --list-styles      Показать все стили с образцами цветов
  -S, --styles           Интерактивный выбор стрелками:
                           ← / →  — предыдущий / следующий стиль
                           ↑ / ↓  — вкл / выкл инверсию
                           Enter  — применить, q / Esc — отмена

ВЫВОД:
  -t, --type <terminal|png|svg|txt>  Формат (по умолчанию terminal)
  -o, --output <файл>    Сохранить в файл; тип определится по расширению
      --compact          Компактный вывод в терминале (половинная высота)
      --no-color         Вывод в терминал без ANSI-цветов
  -P, --pager            Листать вывод через less (включено по умолчанию в терминале)
      --no-pager         Отключить пейджер (в т.ч. заданный в ~/.qrrc)
      --info             Подробная сводка по сегментам и кодировке
  -d, --decode <файл>    Прочитать QR из PNG/JPEG через zbarimg и вывести текст
  -D, --scan             Сканировать QR с веб-камеры (ffmpeg + zbarimg)
      --device <путь>    Камера для --scan (по умолчанию /dev/video0)
      --scan-timeout <сек>  Ждать QR столько секунд (по умолчанию 30)
      --from-file <файл> Пакетно: одна непустая строка = один QR
  -h, --help             Показать эту справку

НАСТРОЙКИ:
  Файл ~/.qrrc (JSON) задаёт значения по умолчанию, например:
    {"ec":"H","dark":"#1e90ff","compact":true,"type":"png"}
  Аргументы командной строки перекрывают настройки. --no-config — не читать файл.

ПРИМЕРЫ:
  qr "Привет, мир!"
  qr --mode numeric "1234567890"
  qr --mode alphanumeric "ORDER-42"
  qr --mode byte -e Q --dark '#1e90ff' --light '#ffffff' "тест"
  qr -t png -o qr.png --scale 12 "https://example.org"
  qr -t svg -o qr.svg --margin 2 --info "текст"
  qr --eci 26 --info "текст в UTF-8"
  qr                       # меню: 1 — сканировать, 2 — создать
  qr --decode qr.png
  qr --scan --device /dev/video0
  qr --from-file links.txt --compact
  qr --list-styles
  qr --no-pager --list-styles
  qr --style neon "светится"
  qr --styles "выбери расцветку стрелками"
  cat link.txt | qr --compact
`;

// ---------------------------------------------------------------------------
// Парсинг и валидация аргументов
// ---------------------------------------------------------------------------

// Разрешённые ключи ~/.qrrc (защита от случайных/вредных флагов в конфиге).
const CONFIG_KEYS = new Set([
  '--mode', '--sjis', '--no-sjis', '--eci', '--ec', '--version', '--mask',
  '--scale', '--margin', '--dark', '--light', '--invert', '--type',
  '--output', '--compact', '--no-color', '--info', '--no-config', '--style',
  '--pager', '--no-pager', '--scan', '--device', '--scan-timeout',
]);

/** Подставить значения из ~/.qrrc перед аргументами CLI (CLI имеет приоритет). */
function loadConfigArgs(argv) {
  if (argv.includes('--no-config') || !process.env.HOME) return argv;

  const file = path.join(process.env.HOME, '.qrrc');
  let json;
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return argv;
    throw new Error(`~/.qrrc: некорректный JSON (${err.message})`);
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('~/.qrrc должен содержать JSON-объект.');
  }

  const fromConfig = [];
  for (const [key, value] of Object.entries(json)) {
    const flag = '--' + key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
    if (!CONFIG_KEYS.has(flag)) {
      process.stderr.write(`${C.yellow}Внимание: неизвестный ключ ~/.qrrc: ${key} (пропущен)${C.reset}\n`);
      continue;
    }
    if (value === null || value === undefined) continue;
    if (typeof value === 'boolean') {
      if (value) fromConfig.push(flag);
      else if (flag === '--pager') fromConfig.push('--no-pager');
    } else {
      fromConfig.push(flag, String(value));
    }
  }
  return [...fromConfig, ...argv];
}

function parseArgs(argv) {
  const raw = {
    mode: 'auto',
    sjis: false,
    noSjis: false,
    eci: null,
    ec: 'M',
    version: null,
    mask: null,
    scale: '8',
    margin: '4',
    dark: null,
    light: null,
    invert: false,
    style: null,
    type: null,
    output: null,
    compact: false,
    noColor: false,
    pager: false,
    noPager: false,
    info: false,
    decode: null,
    scan: false,
    device: null,
    scanTimeout: null,
    fromFile: null,
    listStyles: false,
    styles: false,
    help: false,
    parts: [],
  };

  const valueFlags = {
    '--mode': 'mode', '-m': 'mode',
    '--ec': 'ec', '-e': 'ec',
    '--version': 'version', '-v': 'version',
    '--mask': 'mask',
    '--scale': 'scale', '-s': 'scale',
    '--margin': 'margin',
    '--dark': 'dark',
    '--light': 'light',
    '--type': 'type', '-t': 'type',
    '--output': 'output', '-o': 'output',
    '--eci': 'eci',
    '--decode': 'decode', '-d': 'decode',
    '--device': 'device',
    '--scan-timeout': 'scanTimeout',
    '--from-file': 'fromFile', '--batch': 'fromFile',
    '--style': 'style',
  };

  const boolFlags = {
    '--sjis': 'sjis',
    '--no-sjis': 'noSjis',
    '--invert': 'invert',
    '--compact': 'compact',
    '--no-color': 'noColor',
    '--pager': 'pager', '-P': 'pager',
    '--no-pager': 'noPager',
    '--info': 'info',
    '--no-config': 'noConfig',
    '--scan': 'scan', '-D': 'scan',
    '--list-styles': 'listStyles',
    '--styles': 'styles', '-S': 'styles',
    '--help': 'help', '-h': 'help',
  };

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;

    if (arg === '--') {
      raw.parts.push(...argv.slice(i + 1));
      break;
    }

    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 2) {
      inline = arg.slice(eq + 1);
      arg = arg.slice(0, eq);
    }

    if (Object.prototype.hasOwnProperty.call(boolFlags, arg)) {
      if (inline !== null) {
        throw new Error(`Флаг ${arg} не принимает значение.`);
      }
      const key = boolFlags[arg];
      raw[key] = true;
      // Последний флаг побеждает: --pager снимает --no-pager и наоборот.
      if (key === 'pager') raw.noPager = false;
      if (key === 'noPager') raw.pager = false;
      continue;
    }

    if (Object.prototype.hasOwnProperty.call(valueFlags, arg)) {
      let val = inline;
      if (val === null) {
        val = argv[++i];
        if (val === undefined) throw new Error(`Флагу ${arg} нужно значение.`);
      }
      raw[valueFlags[arg]] = val;
      continue;
    }

    if (arg === '--content' || arg === '-c') {
      let val = inline;
      if (val === null) {
        val = argv[++i];
        if (val === undefined) throw new Error(`Флагу ${arg} нужно значение.`);
      }
      raw.parts.push(val);
      continue;
    }

    raw.parts.push(arg);
  }

  return raw;
}

function parseColor(value, name) {
  if (value === null || value === undefined) return null;
  let s = String(value).trim().replace(/^#/, '');
  if (!/^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) {
    throw new Error(`${name}: некорректный hex-цвет "${value}". Пример: #ff5500`);
  }
  if (s.length === 3) s = s.split('').map((ch) => ch + ch).join('');
  return '#' + s.toLowerCase();
}

function intInRange(value, name, min, max, fallback) {
  if (value === null || value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name}: ожидается целое число от ${min} до ${max}, получено "${value}".`);
  }
  return n;
}

function normalize(raw) {
  const mode = String(raw.mode).toLowerCase();
  if (!['auto', 'numeric', 'alphanumeric', 'byte', 'kanji'].includes(mode)) {
    throw new Error(`Неизвестный режим "${raw.mode}". Допустимо: auto, numeric, alphanumeric, byte, kanji.`);
  }

  // ECI — метка байтового потока; связка с Kanji не читается рядом сканеров
  // (проверено на zbarimg), поэтому такой combination явно запрещаем.
  if (raw.eci !== null && raw.eci !== undefined && (mode === 'kanji' || raw.sjis)) {
    throw new Error('ECI несовместим с кандзи/SJIS. Используйте --mode byte или уберите --eci.');
  }

  const ec = String(raw.ec).toUpperCase();
  if (!EC_LEVELS.includes(ec)) {
    throw new Error(`Неизвестный уровень коррекции "${raw.ec}". Допустимо: ${EC_LEVELS.join(', ')}.`);
  }

  let type = raw.type === null ? null : String(raw.type).toLowerCase();
  if (type === 'image/png') type = 'png';
  if (type === 'utf8') type = 'txt';
  if (type !== null && !OUTPUT_TYPES.includes(type)) {
    throw new Error(`Неизвестный формат "${raw.type}". Допустимо: ${OUTPUT_TYPES.join(', ')}.`);
  }

  // Если тип явно не задан, а файл указан — угадываем по расширению.
  if (type === null && raw.output !== null) {
    const ext = path.extname(String(raw.output)).toLowerCase();
    if (EXT_TO_TYPE[ext]) type = EXT_TO_TYPE[ext];
  }
  if (type === null) type = 'terminal';

  const style = resolveStyle(raw.style);
  let dark = parseColor(raw.dark, '--dark');
  let light = parseColor(raw.light, '--light');
  // Стиль задаёт базу, явные --dark/--light её перекрывают.
  if (style) {
    if (dark === null) dark = style.dark;
    if (light === null) light = style.light;
  }
  if (dark === null) dark = '#000000';
  if (light === null) light = '#ffffff';
  if (raw.invert || (style && style.invert)) [dark, light] = [light, dark];

  const eci = raw.eci === null || raw.eci === undefined
    ? null
    : intInRange(raw.eci, '--eci', 0, 127, null);

  const cfg = {
    mode,
    sjis: raw.sjis,
    noSjis: raw.noSjis,
    eci,
    ec,
    version: intInRange(raw.version, '--version', 1, 40, null),
    mask: intInRange(raw.mask, '--mask', 0, 7, null),
    scale: intInRange(raw.scale, '--scale', 1, 100, 8),
    margin: intInRange(raw.margin, '--margin', 0, 100, 4),
    dark,
    light,
    styleId: style ? style.id : null,
    gradient: style && style.gradient ? style.gradient : null,
    cell: style && style.cell ? style.cell : '  ',
    glyph: style && style.glyph ? style.glyph : '██',
    type,
    output: raw.output === null ? null : String(raw.output),
    compact: raw.compact,
    noColor: raw.noColor,
    // По умолчанию включён в интерактивном терминале; --no-pager выключает.
    pager: Boolean(!raw.noPager && process.stdout.isTTY),
    info: raw.info,
    decode: raw.decode === null ? null : String(raw.decode),
    scan: Boolean(raw.scan),
    device: raw.device === null ? '/dev/video0' : String(raw.device),
    scanTimeout: intInRange(raw.scanTimeout, '--scan-timeout', 1, 600, 30),
    fromFile: raw.fromFile === null ? null : String(raw.fromFile),
    listStyles: raw.listStyles,
    styles: raw.styles,
    help: raw.help,
    parts: raw.parts,
  };

  if (cfg.type !== 'terminal' && cfg.output === null) {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    cfg.output = `qrcode-${stamp}.${cfg.type === 'txt' ? 'txt' : cfg.type}`;
  }

  return cfg;
}

// ---------------------------------------------------------------------------
// Получение содержимого
// ---------------------------------------------------------------------------

async function acquireContent(parts) {
  if (parts.length > 0) {
    const content = parts.join(' ');
    if (content.length === 0) throw new Error('Пустое содержимое.');
    return content;
  }

  if (!process.stdin.isTTY) {
    let buf = '';
    for await (const chunk of process.stdin) buf += chunk;
    const content = buf.replace(/\r?\n$/, '');
    if (content.length === 0) throw new Error('stdin пуст — нечего кодировать.');
    return content;
  }

  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${C.cyan}Введите содержимое QR-кода:${C.reset} `, (answer) => {
      rl.close();
      if (answer.length === 0) {
        reject(new Error('Пустой ввод — нечего кодировать.'));
        return;
      }
      resolve(answer);
    });
  });
}

/** Меню при запуске `qr` без аргументов: сканировать или создать. */
function chooseAction() {
  return new Promise((resolve, reject) => {
    process.stdout.write(`${C.cyan}Что делаем?${C.reset}\n`
      + `  ${C.green}1${C.reset} — сканировать QR с камеры\n`
      + `  ${C.green}2${C.reset} — создать QR\n`);
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question('Выберите 1 или 2: ', (answer) => {
      rl.close();
      const value = String(answer).trim();
      if (value === '1') return resolve('scan');
      if (value === '2') return resolve('create');
      return reject(new Error('Нужно ввести 1 (сканировать) или 2 (создать).'));
    });
  });
}

// ---------------------------------------------------------------------------
// Генерация QR
// ---------------------------------------------------------------------------

/** Проверка: все ли «кандзи-подобные» символы есть в таблице SJIS. */
function sjisSafe(content) {
  for (const ch of content) {
    if (Regex.testKanji(ch) && !toSJIS(ch)) return false;
  }
  return true;
}

/** Общие опции библиотеки — используются и для терминала, и для файла. */
function libOptions(content, cfg) {
  const opts = { errorCorrectionLevel: cfg.ec };
  if (cfg.version !== null) opts.version = cfg.version;
  if (cfg.mask !== null) opts.maskPattern = cfg.mask;
  if (cfg.eci !== null) opts.eci = cfg.eci;

  // Kanji: в ручном режиме — всегда; в авто — только если все символы
  // гарантированно есть в SJIS-таблице и режим не запрещён флагом.
  const wantSjis = cfg.mode === 'kanji'
    || (cfg.mode === 'auto' && cfg.eci === null
      && (cfg.sjis || (!cfg.noSjis && sjisSafe(content))));
  if (wantSjis) opts.toSJISFunc = toSJIS;

  return opts;
}

function qrInput(content, cfg) {
  return cfg.mode === 'auto'
    ? content
    : [{ data: content, mode: MODES[cfg.mode] }];
}

function createQr(content, cfg) {
  // В авто-режиме библиотека сама распределяет текст по сегментам,
  // минимизируя суммарное число бит.
  return QRCode.create(qrInput(content, cfg), libOptions(content, cfg));
}

function saveQr(content, cfg, output) {
  const opts = Object.assign({}, libOptions(content, cfg), {
    scale: cfg.scale,
    margin: cfg.margin,
    color: { dark: cfg.dark, light: cfg.light },
    type: cfg.type,
  });
  return QRCode.toFile(output || cfg.output, qrInput(content, cfg), opts);
}

// ---------------------------------------------------------------------------
// Информация
// ---------------------------------------------------------------------------

function segmentBits(seg, version) {
  return seg.getBitsLength() + 4 + Mode.getCharCountIndicator(seg.mode, version);
}

function printInfo(content, qr, cfg, label) {
  const utf8Bytes = Buffer.byteLength(content, 'utf8');
  const eciSegment = qr.segments.find((seg) => seg.mode.bit === 7);
  const dataSegments = qr.segments.filter((seg) => seg.mode.bit !== 7);
  const segDesc = dataSegments.map((seg) => {
    const key = MODE_BY_BIT[seg.mode.bit] || 'byte';
    return `${MODE_LABEL[key]}(${seg.getLength()})`;
  }).join(' + ');

  const modeDesc = cfg.mode === 'auto'
    ? `авто → ${segDesc}`
    : `${MODE_LABEL[cfg.mode]} (вручную)`;

  const line = [
    `${C.bold}Режим:${C.reset} ${modeDesc}`,
    `ECC ${cfg.ec} (${EC_HINT[cfg.ec]})`,
    `Версия ${qr.version} · ${qr.modules.size}×${qr.modules.size} модулей`,
    `Маска ${qr.maskPattern}`,
  ];
  if (eciSegment) {
    line.push(`ECI ${String(eciSegment.getLength()).padStart(6, '0')}` +
      (eciSegment.getLength() === 26 ? ' (UTF-8)' : ''));
  }
  out(`${label ? `${C.bold}${label}${C.reset}\n` : ''}${line.join(`${C.dim} │ ${C.reset}`)}\n`);

  if (!cfg.info) {
    out(`${C.dim}Подробности: --info${C.reset}\n\n`);
    return;
  }

  const totalBits = qr.segments.reduce((sum, seg) => sum + segmentBits(seg, qr.version), 0);
  out(`\n${C.bold}Подробная сводка${C.reset}\n`);
  out(`  Содержимое : ${JSON.stringify(content)}\n`);
  out(`  Длина     : ${content.length} символов / ${utf8Bytes} байт в UTF-8\n`);
  out(`  Сегменты  :\n`);
  dataSegments.forEach((seg, i) => {
    const key = MODE_BY_BIT[seg.mode.bit] || 'byte';
    const bits = segmentBits(seg, qr.version);
    out(
      `    ${i + 1}) ${MODE_LABEL[key].padEnd(18)} ${String(seg.getLength()).padStart(5)} ед. · ${String(bits).padStart(6)} бит ` +
      `(4 бит индикатор + ${Mode.getCharCountIndicator(seg.mode, qr.version)} бит счётчик)\n`
    );
  });
  if (eciSegment) {
    out(`  ECI       : ${String(eciSegment.getLength()).padStart(6, '0')}` +
      `${eciSegment.getLength() === 26 ? ' (UTF-8)' : ''} · 12 бит\n`);
  }
  out(`  Бит данных: ${totalBits} (без учёта терминатора и выравнивания)\n`);
  out(`  Цвета     : тёмный ${cfg.dark}, светлый ${cfg.light}` +
    `${cfg.styleId ? ` · стиль ${cfg.styleId}` : ''}\n`);
  out(`  Поля      : ${cfg.margin} модулей\n\n`);
}

// ---------------------------------------------------------------------------
// Терминальный рендер
// ---------------------------------------------------------------------------

function hexToRgb(hex) {
  let s = hex.replace('#', '');
  if (s.length === 8) s = s.slice(0, 6);
  if (s.length === 3) s = s.split('').map((ch) => ch + ch).join('');
  return [
    parseInt(s.slice(0, 2), 16),
    parseInt(s.slice(2, 4), 16),
    parseInt(s.slice(4, 6), 16),
  ];
}

function renderTerminal(qr, cfg) {
  const { size, data } = qr.modules;
  const margin = cfg.margin;
  const darkRgb = hexToRgb(cfg.dark);
  const lightRgb = hexToRgb(cfg.light);
  const color = !cfg.noColor;
  const RESET = '\x1b[0m';
  const bg = (rgb) => `\x1b[48;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
  const fg = (rgb) => `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`;
  const cell = cfg.cell || '  ';
  const glyph = cfg.glyph || '██';
  const stops = cfg.gradient && cfg.gradient.length > 1
    ? cfg.gradient.map(hexToRgb) : null;

  const span = Math.max(1, size + 2 * margin - 1);
  function darkColorAt(row) {
    if (!stops) return darkRgb;
    const t = ((row + margin) / span) * (stops.length - 1);
    const i = Math.min(stops.length - 2, Math.floor(t));
    const f = t - i;
    return stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f));
  }

  const isDark = (row, col) =>
    row >= 0 && row < size && col >= 0 && col < size && data[row * size + col] === 1;

  const lines = [];
  const from = -margin;
  const to = size + margin;

  if (cfg.compact && color) {
    // Два ряда модулей в одну строку: верх — foreground, низ — background.
    for (let row = from; row < to; row += 2) {
      let line = '';
      for (let col = from; col < to; col++) {
        line += fg(isDark(row, col) ? darkColorAt(row) : lightRgb) +
          bg(isDark(row + 1, col) ? darkColorAt(row + 1) : lightRgb) + '▀';
      }
      lines.push(line + RESET);
    }
  } else if (cfg.compact) {
    for (let row = from; row < to; row += 2) {
      let line = '';
      for (let col = from; col < to; col++) {
        const top = isDark(row, col);
        const bottom = isDark(row + 1, col);
        line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
      }
      lines.push(line);
    }
  } else {
    for (let row = from; row < to; row++) {
      let line = '';
      for (let col = from; col < to; col++) {
        const dark = isDark(row, col);
        line += color
          ? bg(dark ? darkColorAt(row) : lightRgb) + cell
          : (dark ? glyph : cell);
      }
      lines.push(color ? line + RESET : line);
    }
  }

  return `\n${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Интерактивный выбор расцветки (стрелками)
// ---------------------------------------------------------------------------

function styleCfg(cfg, style, inverted) {
  let dark = style.dark;
  let light = style.light;
  if (inverted) [dark, light] = [light, dark];
  return Object.assign({}, cfg, {
    dark,
    light,
    gradient: style.gradient || null,
    cell: style.cell || '  ',
    glyph: style.glyph || '██',
    styleId: style.id,
    noColor: false,
  });
}

async function pickStyleInteractive(content, cfg, qr) {
  if (!process.stdin.isTTY) {
    throw new Error('Интерактивный выбор (-S/--styles) требует терминал (TTY).');
  }

  let index = Math.max(0, STYLES.findIndex((s) => s.id === cfg.styleId));
  let inverted = false;
  let lastPreview = null;

  const render = () => {
    const style = STYLES[index];
    const preview = styleCfg(cfg, style, inverted);
    const needed = (qr.modules.size + 2 * cfg.margin) * preview.cell.length;
    if (needed > (process.stdout.columns || 80) - 2) {
      preview.compact = true;
      preview.cell = ' ';
    }
    lastPreview = preview;

    process.stdout.write('\x1b[H\x1b[2J');
    process.stdout.write(`${C.bold}Выбор расцветки${C.reset}  ` +
      `${C.dim}(${index + 1}/${STYLES.length})${C.reset}\n\n`);
    process.stdout.write(`  ${styleSwatch(style, true)}  ${C.bold}${style.name}${C.reset} ` +
      `${C.dim}${style.id}${C.reset}` +
      `${inverted ? ` ${C.yellow}[инвертировано]${C.reset}` : ''}` +
      `${style.gradient ? ` ${C.cyan}градиент${C.reset}` : ''}\n`);
    process.stdout.write(`  ${C.dim}${style.dark} / ${style.light}${C.reset}\n`);
    process.stdout.write(renderTerminal(qr, preview));
    process.stdout.write(`\n  ${C.bold}← →${C.reset} стиль   ` +
      `${C.bold}↑ вкл / ↓ выкл${C.reset} инверсия   ` +
      `${C.bold}Enter${C.reset} применить   ${C.bold}q / Esc${C.reset} отмена\n`);
  };

  return new Promise((resolve) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let pending = '';

    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(wasRaw || false);
      stdin.pause();
      process.stdout.write('\x1b[0m');
    };
    const finish = (value) => { cleanup(); resolve(value); };

    const handle = (key) => {
      if (key === '\x03' || key === 'q' || key === '\x1b') { finish(null); return; }
      if (key === '\r' || key === '\n') {
        finish(Object.assign({}, lastPreview, { noColor: cfg.noColor }));
        return;
      }
      if (key === '\x1b[C') { index = (index + 1) % STYLES.length; render(); return; }
      if (key === '\x1b[D') { index = (index - 1 + STYLES.length) % STYLES.length; render(); return; }
      if (key === '\x1b[A') { inverted = true; render(); return; }
      if (key === '\x1b[B') { inverted = false; render(); return; }
    };

    const onData = (chunk) => {
      pending += chunk;
      while (pending.length) {
        if (pending[0] === '\x1b') {
          if (pending.length === 1) break;
          if (pending[1] === '[') {
            if (pending.length < 3) break;
            const seq = pending.slice(0, 3);
            pending = pending.slice(3);
            handle(seq);
          } else {
            pending = pending.slice(1);
            handle('\x1b');
          }
        } else {
          const ch = pending[0];
          pending = pending.slice(1);
          handle(ch);
        }
      }
    };

    stdin.on('data', onData);
    render();
  });
}

// ---------------------------------------------------------------------------
// Декодирование и пакетный режим
// ---------------------------------------------------------------------------

/** Сканирование QR с камеры через ffmpeg + zbarimg (без дополнительных пакетов). */
function scanFromCamera(cfg) {
  for (const [bin, hint] of [
    ['ffmpeg', 'установите ffmpeg'],
    ['zbarimg', 'установите пакет zbar-tools'],
  ]) {
    const probe = spawnSync(bin, ['--version'], { stdio: 'ignore' });
    if (probe.error) {
      if (probe.error.code === 'ENOENT') throw new Error(`Для --scan нужен ${bin} (${hint}).`);
      throw probe.error;
    }
  }
  if (!fs.existsSync(cfg.device)) {
    throw new Error(`Камера ${cfg.device} не найдена. Укажите другую через --device.`);
  }

  const frame = path.join(os.tmpdir(), `qr-scan-${process.pid}.png`);
  const deadline = Date.now() + cfg.scanTimeout * 1000;
  let attempts = 0;
  out(`${C.dim}Наведите камеру на QR-код... Ctrl+C — отмена.${C.reset}\n`);

  try {
    while (Date.now() < deadline) {
      attempts++;
      try { fs.unlinkSync(frame); } catch { /* frame ещё нет */ }

      const cap = spawnSync('ffmpeg', [
        '-y', '-loglevel', 'error', '-f', 'v4l2', '-video_size', '640x480',
        '-i', cfg.device, '-frames:v', '1', frame,
      ], { stdio: 'ignore', timeout: 5000 });

      if (cap.error) throw cap.error;
      if (cap.status !== 0 || !fs.existsSync(frame)) {
        if (attempts === 1) {
          throw new Error(`Не удалось получить кадр с ${cfg.device}. Проверьте, что камера свободна.`);
        }
      } else {
        const res = spawnSync('zbarimg', ['--quiet', '--raw', frame], {
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
        });
        if (res.status === 0) {
          const text = String(res.stdout || '').replace(/\r?\n$/, '');
          if (text) {
            out(`${C.green}✓ Сканировано:${C.reset} ${text}\n`);
            return text;
          }
        }
      }

      // Небольшая пауза между кадрами, чтобы не забивать CPU.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
    }
  } finally {
    try { fs.unlinkSync(frame); } catch { /* уже удалён */ }
  }

  throw new Error(`QR-код не найден за ${cfg.scanTimeout} с. Поднесите код ближе к камере или увеличьте --scan-timeout.`);
}

function decodeFile(file) {
  if (!fs.existsSync(file)) throw new Error(`Файл не найден: ${file}`);

  const res = spawnSync('zbarimg', ['--quiet', '--raw', file], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) {
    if (res.error.code === 'ENOENT') {
      throw new Error('Для --decode нужен zbarimg (установите пакет zbar-tools).');
    }
    throw res.error;
  }
  if (res.status !== 0) {
    const detail = String(res.stderr || '').trim().split('\n').filter(Boolean).pop()
      || `zbarimg завершился с кодом ${res.status}`;
    throw new Error(`Не удалось прочитать QR из ${file}: ${detail}`);
  }
  const text = String(res.stdout || '').replace(/\r?\n$/, '');
  if (!text) throw new Error(`В файле ${file} не найден QR-код.`);
  out(`${C.green}✓ Расшифровано:${C.reset} ${file}\n${text}\n`);
}

function readLines(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`Файл не найден: ${file}`);
    throw err;
  }
  return text.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** Один QR: сводка + терминал или файл. */
async function emit(content, cfg, label, output) {
  const qr = createQr(content, cfg);
  printInfo(content, qr, cfg, label);

  if (cfg.type === 'terminal') {
    out(renderTerminal(qr, cfg));
    return;
  }
  const target = output || cfg.output;
  await saveQr(content, cfg, target);
  out(`${C.green}✓ Сохранено:${C.reset} ${target} (${cfg.type.toUpperCase()})\n`);
}

async function batchGenerate(cfg) {
  const lines = readLines(cfg.fromFile);
  if (lines.length === 0) throw new Error(`В файле ${cfg.fromFile} нет непустых строк (строки с # игнорируются).`);

  const total = lines.length;
  for (let i = 0; i < total; i++) {
    const line = lines[i];
    const preview = line.length > 60 ? `${line.slice(0, 57)}...` : line;
    const label = `[${i + 1}/${total}] ${preview}`;

    let output = null;
    if (cfg.type !== 'terminal') {
      const detectedExt = path.extname(cfg.output || '').toLowerCase();
      const ext = EXT_TO_TYPE[detectedExt]
        ? detectedExt
        : `.${cfg.type === 'txt' ? 'txt' : cfg.type}`;
      // Путь без расширения считаем каталогом назначения.
      const dir = cfg.output && !EXT_TO_TYPE[detectedExt] ? cfg.output
        : (cfg.output ? path.dirname(cfg.output) : '.');
      fs.mkdirSync(dir, { recursive: true });
      output = path.join(dir, `qr-${String(i + 1).padStart(3, '0')}${ext}`);
    }
    await emit(line, cfg, label, output);
  }
}

// ---------------------------------------------------------------------------
// Обработка ошибок
// ---------------------------------------------------------------------------

function friendlyError(err) {
  const msg = err && err.message ? err.message : String(err);
  if (/cannot be encoded with mode/i.test(msg)) {
    return `${msg}\n  -> Выберите другой режим, например --mode byte, или оставьте auto.`;
  }
  if (/Invalid SJIS character/i.test(msg)) {
    return `Текст нельзя закодировать в режиме КАНДЗИ (нет соответствия в таблице Shift-JIS).\n  -> Используйте --mode byte или auto.`;
  }
  if (/too big to be stored/i.test(msg)) {
    return `Слишком много данных для QR-кода. Уменьшите текст или снизьте ECC (-e L).`;
  }
  if (/chosen QR Code version cannot contain/i.test(msg)) {
    return `${msg.trim()}\n  -> Уберите -v/--version или увеличьте версию.`;
  }
  if (/amount of data/i.test(msg)) {
    return `Данные не помещаются в выбранную конфигурацию QR.`;
  }
  return msg;
}

// ---------------------------------------------------------------------------
// Точка входа
// ---------------------------------------------------------------------------

async function main() {
  const cliArgs = process.argv.slice(2);
  const cfg = normalize(parseArgs(loadConfigArgs(cliArgs)));
  if (cfg.noColor) disableColors();

  if (cfg.help) {
    return maybePager(cfg, () => { out(HELP); });
  }
  if (cfg.listStyles) {
    return maybePager(cfg, () => { printStyles(!cfg.noColor); });
  }
  if (cfg.decode) {
    return maybePager(cfg, () => { decodeFile(cfg.decode); });
  }
  if (cfg.scan) {
    return maybePager(cfg, () => { scanFromCamera(cfg); });
  }
  if (cfg.fromFile) {
    // -o без расширения в пакетном режиме означает каталог → нужен файловый тип.
    if (cfg.output !== null && cfg.type === 'terminal') cfg.type = 'png';
    return maybePager(cfg, () => batchGenerate(cfg));
  }

  // Голый `qr` в терминале — меню, а не сразу приглашение ввода.
  const showMenu = cliArgs.length === 0 && process.stdin.isTTY
    && !cfg.listStyles && !cfg.styles && cfg.parts.length === 0;
  if (showMenu) {
    const action = await chooseAction();
    if (action === 'scan') {
      return maybePager(cfg, () => { scanFromCamera(cfg); });
    }
  }

  let cfgFinal = cfg;
  const content = await acquireContent(cfg.parts);

  if (cfg.styles) {
    const picked = await pickStyleInteractive(content, cfg, createQr(content, cfg));
    if (!picked) {
      out(`${C.dim}Отменено — стиль не применён.${C.reset}\n`);
      return;
    }
    cfgFinal = picked;
  }

  await maybePager(cfg, async () => {
    await emit(content, cfgFinal);
    if (cfgFinal.type !== 'terminal' && (cfgFinal.scale !== 8 || cfgFinal.margin !== 4)) {
      out(`${C.dim}  масштаб ${cfgFinal.scale} · поля ${cfgFinal.margin}${C.reset}\n`);
    }
  });
}

main().catch((err) => {
  process.stderr.write(`${C.red}Ошибка:${C.reset} ${friendlyError(err)}\n`);
  process.exitCode = 1;
});
