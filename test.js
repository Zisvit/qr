'use strict';

const assert = require('assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const QR = path.join(__dirname, 'qr.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-test-'));

let passed = 0;
function run(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}

function call(args, input) {
  return spawnSync(process.execPath, [QR, ...args], {
    encoding: 'utf8',
    input,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function ok(res) {
  assert.strictEqual(res.status, 0, `status=${res.status}\nstderr=${res.stderr}\nstdout=${res.stdout}`);
  return res.stdout;
}

console.log('Тесты terminal-qr:\n');

run('справка --help', () => {
  const out = ok(call(['--help']));
  assert.match(out, /ОПЦИИ КОДИРОВКИ/);
  assert.match(out, /--mode/);
  assert.match(out, /--info/);
});

run('справка упоминает --pager', () => {
  const out = ok(call(['--help']));
  assert.match(out, /-P, --pager/);
  assert.match(out, /--no-pager/);
});

run('справка упоминает --scan и меню', () => {
  const out = ok(call(['--help']));
  assert.match(out, /-D, --scan/);
  assert.match(out, /--device/);
  assert.match(out, /--scan-timeout/);
  assert.match(out, /1 — сканировать/);
});

run('--scan-timeout валидируется', () => {
  const res = call(['--no-color', '--scan-timeout', '0', '--scan']);
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /--scan-timeout/);
});

run('--scan с несуществующей камерой — понятная ошибка', () => {
  const res = call(['--no-color', '--scan', '--device', '/dev/no-such-camera']);
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stderr, /не найдена/);
});

run('--pager без TTY не ломает вывод', () => {
  const out = ok(call(['--no-color', '--pager', '--info', 'pager test']));
  assert.match(out, /pager test/);
});

run('--no-pager без TTY работает', () => {
  const out = ok(call(['--no-color', '--no-pager', '--info', 'no pager test']));
  assert.match(out, /no pager test/);
});

run('авто: цифры -> NUMERIC', () => {
  const out = ok(call(['--no-color', '--info', '1234567890']));
  assert.match(out, /авто → ЧИСЛОВОЙ\(10\)/);
  assert.doesNotMatch(out, /БАЙТОВЫЙ/);
});

run('авто: смешанный текст -> несколько сегментов', () => {
  const out = ok(call(['--no-color', '--info', '123ABCabc']));
  assert.match(out, /БУКВЕННО-ЦИФРОВОЙ/);
  assert.match(out, /БАЙТОВЫЙ/);
});

run('авто: кириллица (sjisSafe) -> KANJI', () => {
  const out = ok(call(['--no-color', '--info', 'Привет, мир!']));
  assert.match(out, /авто → КАНДЗИ/);
});

run('--no-sjis запрещает KANJI в авто', () => {
  const out = ok(call(['--no-color', '--no-sjis', '--info', 'Привет, мир!']));
  assert.match(out, /авто → БАЙТОВЫЙ/);
  assert.doesNotMatch(out, /КАНДЗИ/);
});

run('украинские буквы вне SJIS остаются BYTE', () => {
  const out = ok(call(['--no-color', '--info', 'їжак']));
  assert.match(out, /БАЙТОВЫЙ/);
});

run('ECI 26: метка в сводке и чтение zbarimg', () => {
  const out = ok(call(['--no-color', '--eci', '26', '--info', 'Привет ECI']));
  assert.match(out, /ECI 000026 \(UTF-8\)/);
  assert.doesNotMatch(out, /КАНДЗИ\(26\)/);
  const file = path.join(tmp, 'eci.png');
  ok(call(['--eci', '26', '-o', file, 'Привет ECI']));
  const z = spawnSync('zbarimg', ['--quiet', '--raw', file], { encoding: 'utf8' });
  if (z.status === 0) {
    assert.match(z.stdout, /Привет ECI/);
  } else {
    console.log('    (zbarimg недоступен — пропуск decode-проверки ECI)');
  }
});

run('ECI принудительно отключает Kanji в авто', () => {
  const out = ok(call(['--no-color', '--eci', '26', '--info', 'Привет']));
  assert.match(out, /авто → БАЙТОВЫЙ/);
  assert.doesNotMatch(out, /КАНДЗИ/);
});

run('ECI + kanji/SJIS запрещены', () => {
  assert.notStrictEqual(call(['--eci', '26', '-m', 'kanji', '漢字']).status, 0);
  assert.notStrictEqual(call(['--eci', '26', '--sjis', 'Привет']).status, 0);
});

run('некорректный ECI отклоняется', () => {
  assert.notStrictEqual(call(['--eci', '999', 'x']).status, 0);
});

run('ручной режим byte с кириллицей', () => {
  const out = ok(call(['--no-color', '-m', 'byte', 'Привет']));
  assert.match(out, /БАЙТОВЫЙ \(вручную\)/);
});

run('ручной режим alphanumeric', () => {
  const out = ok(call(['--no-color', '--mode=alphanumeric', 'ORDER-42']));
  assert.match(out, /БУКВЕННО-ЦИФРОВОЙ \(вручную\)/);
});

run('ручной режим numeric', () => {
  const out = ok(call(['--no-color', '-m', 'numeric', '12345']));
  assert.match(out, /ЧИСЛОВОЙ \(вручную\)/);
});

run('ручной режим kanji', () => {
  const out = ok(call(['--no-color', '-m', 'kanji', '漢字テスト']));
  assert.match(out, /КАНДЗИ \(вручную\)/);
});

run('несовместимый ручной режим -> понятная ошибка', () => {
  const res = call(['--no-color', '-m', 'numeric', 'abc']);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /cannot be encoded with mode/);
  assert.match(res.stderr, /--mode byte/);
});

run('кастомизация: ECC, версия, маска', () => {
  const out = ok(call(['--no-color', '-v', '5', '--mask', '3', '-e', 'H', 'test']));
  assert.match(out, /ECC H \(~30%\)/);
  assert.match(out, /Версия 5 · 37×37/);
  assert.match(out, /Маска 3/);
});

run('подробная сводка --info', () => {
  const out = ok(call(['--no-color', '--info', 'A1']));
  assert.match(out, /Подробная сводка/);
  assert.match(out, /Бит данных/);
  assert.match(out, /индикатор/);
});

run('--no-color убирает ANSI-коды', () => {
  const out = ok(call(['--no-color', 'hello']));
  assert.doesNotMatch(out, /\x1b\[/);
  assert.match(out, /█/);
});

run('цветной вывод по умолчанию содержит truecolor', () => {
  const out = ok(call(['hello']));
  assert.match(out, /\x1b\[48;2;0;0;0m/);
});

run('--invert меняет цвета местами', () => {
  const plain = ok(call(['--dark', '#ff0000', '--light', '#00ff00', 'x']));
  const inv = ok(call(['--dark', '#ff0000', '--light', '#00ff00', '--invert', 'x']));
  assert.match(plain, /48;2;255;0;0m/);
  assert.match(inv, /48;2;0;255;0m/);
});

run('--compact даёт вдвое меньше строк', () => {
  const full = ok(call(['--no-color', 'x'])).split('\n').filter((l) => l.length).length;
  const compact = ok(call(['--no-color', '--compact', 'x'])).split('\n').filter((l) => l.length).length;
  assert.ok(compact < full, `compact=${compact}, full=${full}`);
});

run('ввод через stdin', () => {
  const out = ok(call(['--no-color'], 'data-from-stdin'));
  assert.match(out, /БАЙТОВЫЙ|БУКВЕННО-ЦИФРОВОЙ/);
});

run('пустой stdin -> ошибка без stack trace', () => {
  const res = call(['--no-color'], '');
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /stdin пуст/);
  assert.doesNotMatch(res.stderr, /at [_a-zA-Z]/);
});

run('некорректные параметры отклоняются', () => {
  assert.notStrictEqual(call(['--dark', 'zzz', 'x']).status, 0);
  assert.notStrictEqual(call(['-v', '99', 'x']).status, 0);
  assert.notStrictEqual(call(['--mask', '8', 'x']).status, 0);
  assert.notStrictEqual(call(['-m', 'weird', 'x']).status, 0);
});

run('PNG: файл создаётся и decode-ится через zbarimg', () => {
  const file = path.join(tmp, 'qr.png');
  ok(call(['-t', 'png', '-o', file, 'https://example.org']));
  assert.ok(fs.existsSync(file));
  assert.strictEqual(fs.readFileSync(file).slice(1, 4).toString(), 'PNG');
  const z = spawnSync('zbarimg', ['--quiet', '--raw', file], { encoding: 'utf8' });
  if (z.status === 0) {
    assert.match(z.stdout, /https:\/\/example\.org/);
  } else {
    console.log('    (zbarimg недоступен — пропуск decode-проверки)');
  }
});

run('PNG: кириллица decode-ится через zbarimg', () => {
  const file = path.join(tmp, 'qr-cyrillic.png');
  ok(call(['-m', 'byte', '-e', 'H', '-o', file, 'Привет, мир!']));
  const z = spawnSync('zbarimg', ['--quiet', '--raw', file], { encoding: 'utf8' });
  if (z.status === 0) {
    assert.match(z.stdout, /Привет, мир!/);
  } else {
    console.log('    (zbarimg недоступен — пропуск decode-проверки)');
  }
});

run('PNG: кастомные цвета, масштаб и поля', () => {
  const file = path.join(tmp, 'qr-custom.png');
  const out = ok(call([
    '-t', 'png', '-o', file, '-s', '10', '--margin', '2',
    '--dark', '#1e90ff', '--light', '#ffffee', '-e', 'H', 'custom-qr',
  ]));
  assert.match(out, /масштаб 10 · поля 2/);
  assert.ok(fs.statSync(file).size > 100);
});

run('--decode: встроенное чтение QR через zbarimg', () => {
  const file = path.join(tmp, 'decode.png');
  ok(call(['-m', 'byte', '-o', file, 'decode-me']));
  const out = ok(call(['--no-color', '--decode', file]));
  assert.match(out, /Расшифровано/);
  assert.match(out, /decode-me/);
});

run('--decode: отсутствующий файл -> понятная ошибка', () => {
  const res = call(['--decode', path.join(tmp, 'nope.png')]);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /Файл не найден/);
});

run('--from-file: пакетная генерация, комментарии и пустые строки', () => {
  const list = path.join(tmp, 'links.txt');
  fs.writeFileSync(list, '# комментарий\nfirst\n\nsecond\n');
  const dir = path.join(tmp, 'batch');
  const out = ok(call(['--no-color', '--from-file', list, '-o', dir]));
  assert.match(out, /\[1\/2\]/);
  assert.match(out, /\[2\/2\]/);
  assert.ok(fs.existsSync(path.join(dir, 'qr-001.png')));
  assert.ok(fs.existsSync(path.join(dir, 'qr-002.png')));
  const z = spawnSync('zbarimg', ['--quiet', '--raw', path.join(dir, 'qr-002.png')], { encoding: 'utf8' });
  if (z.status === 0) assert.match(z.stdout, /second/);
});

run('~/.qrrc: конфиг подставляется, CLI перекрывает, --no-config отключает', () => {
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, '.qrrc'), JSON.stringify({ ec: 'H', noColor: true }));
  const env = Object.assign({}, process.env, { HOME: home });

  const withConfig = spawnSync(process.execPath, [QR, '--info', 'x'], { encoding: 'utf8', env });
  assert.strictEqual(withConfig.status, 0);
  assert.match(withConfig.stdout, /ECC H \(~30%\)/);
  assert.doesNotMatch(withConfig.stdout, /\x1b\[/);

  const overridden = spawnSync(process.execPath, [QR, '-e', 'L', '--info', 'x'], { encoding: 'utf8', env });
  assert.match(overridden.stdout, /ECC L \(~7%\)/);

  const disabled = spawnSync(process.execPath, [QR, '--no-config', '--info', 'x'], { encoding: 'utf8', env });
  assert.match(disabled.stdout, /ECC M \(~15%\)/);
});

run('SVG: файл создаётся', () => {
  const file = path.join(tmp, 'qr.svg');
  ok(call(['-t', 'svg', '-o', file, 'hello svg']));
  const txt = fs.readFileSync(file, 'utf8');
  assert.match(txt, /<svg/);
  assert.match(txt, /path/);
});

run('TXT: файл создаётся с блочными символами', () => {
  const file = path.join(tmp, 'qr.txt');
  ok(call(['-t', 'txt', '-o', file, 'hello txt']));
  const txt = fs.readFileSync(file, 'utf8');
  assert.match(txt, /[█▀▄ ]/);
});

run('автоматическое имя файла по расширению', () => {
  const prev = process.cwd();
  process.chdir(tmp);
  try {
    const out = ok(call(['-o', 'auto.png', 'auto-name']));
    assert.match(out, /auto\.png/);
    assert.ok(fs.existsSync(path.join(tmp, 'auto.png')));
  } finally {
    process.chdir(prev);
  }
});

run('--list-styles: список расцветок', () => {
  const out = ok(call(['--no-color', '--list-styles']));
  assert.match(out, /Доступные стили \(15\)/);
  assert.match(out, /ocean/);
  assert.match(out, /Аврора/);
  assert.match(out, /градиент/);
});

run('--style: расцветка применяется', () => {
  const out = ok(call(['--no-color', '--style', 'ocean', '--info', 'x']));
  assert.match(out, /тёмный #0c4a6e, светлый #e0f2fe/);
  assert.match(out, /стиль ocean/);
  const byName = ok(call(['--no-color', '--style', 'Лес', '--info', 'x']));
  assert.match(byName, /стиль forest/);
});

run('--dark/--light перекрывают стиль', () => {
  const out = ok(call(['--no-color', '--style', 'neon', '--dark', '#ff0000', '--info', 'x']));
  assert.match(out, /тёмный #ff0000, светлый #0b0b15/);
});

run('неизвестный стиль -> понятная ошибка', () => {
  const res = call(['--style', 'no-such-style', 'x']);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /Неизвестный стиль/);
  assert.match(res.stderr, /--list-styles/);
});

run('градиентный стиль даёт разные RGB в выводе', () => {
  const out = ok(call(['--style', 'aurora', '-gradient-']));
  const colors = new Set(out.match(/48;2;\d+;\d+;\d+m/g) || []);
  assert.ok(colors.size > 3, `expected gradient colors, got ${colors.size}`);
});

run('стиль из ~/.qrrc', () => {
  const home = path.join(tmp, 'style-home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, '.qrrc'), JSON.stringify({ style: 'matrix', noColor: true }));
  const env = Object.assign({}, process.env, { HOME: home });
  const res = spawnSync(process.execPath, [QR, '--info', 'x'], { encoding: 'utf8', env });
  assert.strictEqual(res.status, 0);
  assert.match(res.stdout, /стиль matrix/);
});

run('-S без TTY -> понятная ошибка', () => {
  const res = call(['--styles', 'x']);
  assert.strictEqual(res.status, 1);
  assert.match(res.stderr, /требуется терминал|TTY/);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\nВсе тесты пройдены: ${passed}\n`);
