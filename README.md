# terminal-qr

`terminal-qr` — QR-инструмент для терминала на Node.js: генерация, стилизация, экспорт и декодирование в одном CLI. Делает обычные «чёрно-белые квадратики» удобным рабочим инструментом.

## Почему это удобно

- **Понимает контекст:** текст, URL и `user@email` распознаются автоматически.
- **Умеет кодировку как надо:** авто-выбор numeric/alphanumeric/byte/kanji, ручной режим, ECI.
- **Красиво выводит:** 15 встроенных стилей + интерактивный выбор стрелками.
- **Не только показывает:** экспорт в PNG/SVG/TXT, декодирование PNG/JPEG, сканирование с камеры.
- **Подходит для скриптов:** batch-режим из файла, pager, `~/.qrrc`.

## Быстрый старт

```bash
# зависимость
npm install

# QR прямо в терминал
node qr.js "Привет, мир!"

# интерактивное меню (создать / сканировать)
node qr.js

# PNG
node qr.js -t png -o qr.png "https://example.org"

# выбрать стиль стрелками
node qr.js --styles "выбери расцветку стрелками"
```

> Пакет `qrcode` подтягивается из `vendor/qrcode` (`file:vendor/qrcode`).

## Возможности

### Генерация и кодировка
- Авто-определение: URL / email / обычный текст.
- Режимы: `auto`, `numeric`, `alphanumeric`, `byte`, `kanji`.
- ECI-метка (`--eci`, например `26` для UTF-8).
- Уровень коррекции `L/M/Q/H`, версия 1..40, маска 0..7.

### Вывод
- `terminal` (цветной/монохромный, compact).
- `png`, `svg`, `txt`.
- Пейджер `less -R` по умолчанию для TTY (можно отключить).

### Стили
- 15 пресетов (`--list-styles`) + собственные `--dark/--light` + `--invert`.
- Интерактивный выбор: `--styles`.

### Декодирование / сканирование
- `--decode <файл>` — PNG/JPEG через `zbarimg`.
- `--scan` — камера через `ffmpeg + zbarimg` (`--device`, `--scan-timeout`).

### Автоматизация
- `--from-file <файл>` — одна непустая строка = один QR.
- `--info` — сводка по сегментам/кодировке.
- `~/.qrrc` — JSON-настройки по умолчанию (`--no-config` чтобы игнорировать).

## Примеры

```bash
node qr.js --mode numeric "1234567890"
node qr.js --mode alphanumeric "ORDER-42"
node qr.js --mode byte -e Q --dark '#1e90ff' --light '#ffffff' "тест"
node qr.js -t svg -o qr.svg --margin 2 --info "текст"
node qr.js --eci 26 --info "текст в UTF-8"
node qr.js --decode qr.png
node qr.js --scan --device /dev/video0
node qr.js --from-file links.txt --compact
cat link.txt | node qr.js --compact
```

## Важные опции

| Опция | Назначение |
|---|---|
| `-e, --ec <L\|M\|Q\|H>` | Уровень коррекции ошибок |
| `-v, --version <1..40>` | Фиксированная версия QR |
| `--mask <0..7>` | Маска |
| `-s, --scale <px>` | Размер модуля для PNG/SVG |
| `--margin <n>` | Тихая зона |
| `--style <id>` / `--styles` | Стиль / интерактивный выбор |
| `-t, --type <...>` | `terminal/png/svg/txt` |
| `-o, --output <файл>` | Сохранить в файл |
| `--compact`, `--no-color` | Компактный/монохромный терминальный вывод |
| `--from-file <файл>` | Пакетная генерация |
| `--decode` / `--scan` | Декодирование / сканирование |

Полный список: `node qr.js --help`.

## Структура

```text
.
├── qr.js           # CLI: генерация/стили/декод/скан/pager/config
├── test.js         # тесты
├── package.json
└── vendor/qrcode/  # локальная зависимость qrcode
```

## Проверка

```bash
node --check qr.js
node test.js
```

## Ограничения

- Для `--decode` нужен `zbarimg`.
- Для `--scan` нужны `ffmpeg` и `zbarimg`, а также доступ к камере.
- Качество терминального отображения зависит от шрифта/поддержки Unicode и цветов.
