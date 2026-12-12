# terminal-qr (Rust)

CLI для генерации и декодирования QR-кодов в терминале. Rust-версия (замена прежней Node.js-реализации).

## Возможности

- Генерация QR в `terminal` / `png` / `svg` / `txt`.
- Уровень коррекции `L/M/Q/H`, фиксированная версия `1..40`, margin, scale.
- 15 стилей (`--list-styles`) + свои `--dark/--light` + `--invert`, интерактивный выбор `--styles`.
- Компактный терминальный вывод (`--compact`) и `--no-color`.
- `--info` — информация о QR.
- `--decode <файл>` — декодирование через `zbarimg`.
- `--scan` — захват с камеры через `ffmpeg` + `zbarimg` (`--device`, `--scan-timeout`).
- `--from-file <файл>` — пакетная генерация (одна непустая строка = один QR).
- Чтение текста из аргумента или stdin.
- Конфиг по умолчанию: `~/.qrrc` (JSON: `ec`, `scale`, `margin`, `style`, `compact`, `no_color`).

## Быстрый старт

```bash
cargo build --release
./target/release/qr "https://example.com"
```

Примеры:

```bash
qr --compact "HELLO"
qr -e H -t png -o qr.png "текст"
qr -t svg -o qr.svg --margin 2 --info "текст"
qr --style ocean --compact "https://example.com"
qr --decode qr.png
qr --scan --device /dev/video0
qr --from-file links.txt --compact
cat link.txt | qr --compact
```

## Важные опции

| Опция | Назначение |
|---|---|
| `-e, --ec <L\|M\|Q\|H>` | Уровень коррекции ошибок |
| `-v, --qr-version <1..40>` | Фиксированная версия QR |
| `-s, --scale <px>` | Размер модуля для PNG/SVG |
| `--margin <n>` | Тихая зона |
| `--style <id>` / `--styles` | Стиль / интерактивный выбор |
| `-t, --type <...>` | `terminal/png/svg/txt` |
| `-o, --output <файл>` | Сохранить в файл |
| `--compact`, `--no-color` | Компактный/монохромный терминальный вывод |
| `--from-file <файл>` | Пакетная генерация |
| `--decode` / `--scan` | Декодирование / сканирование |

Полный список: `qr --help`.

## Сборка и проверка

```bash
cargo check
cargo test
cargo run -- --compact "test"
```

## Ограничения

- Для `--decode` нужен `zbarimg`.
- Для `--scan` нужны `ffmpeg` и `zbarimg`, а также доступ к камере.
- Аргументы `--mode/--eci/--mask` принимаются для совместимости; выбор маски/ECI в текущей Rust-версии ограничен возможностями используемого QR-движка.
- Качество терминального отображения зависит от шрифта/поддержки Unicode и цветов.
