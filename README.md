# AirFrames

Локальный редактор фотографий для отбора серий и проявки RAW. Разложите кадры на полотне, сравните варианты обработки и экспортируйте отбор с сохранением оригиналов.

[Скачать готовую версию](#скачать-готовую-версию) · [Запуск из исходного кода](#запуск-из-исходного-кода) · [Сборки](https://github.com/AirDsgn/AirFrames/actions/workflows/release.yml) · [Сайт автора](https://uiairat.ru)

![Полотно с фотографиями, оценками и открытым инспектором](docs/screenshots/board.png)

## Возможности

- Импорт файлов и папок, коллекции, звёзды и флаги под каждым снимком. Кнопка рядом с масштабом скрывает и возвращает панель отбора.
- Полотно с панорамированием, масштабированием к курсору и выравниванием кадров в сетку. Выделение открывает инспектор. Двойной щелчок по снимку открывает подробный просмотр.
- Проявка RAW в LibRaw WebAssembly и WebGL 2, баланс белого, тоновые кривые, цветовые диапазоны, чёрно-белый микшер, зерно и виньетка. Гистограмма и сравнение «До / После».
- Кадрирование с отдельной отменой, выравнивание горизонта, поворот и отражение.
- Встроенное шумоподавление и обработка моделей ONNX. Десять пресетов Mono Magic, импорт XMP и выборочное копирование настроек между кадрами.
- Экспорт JPEG, PNG, 16-битного TIFF, быстрого JPEG и WebP, сохранение в папку или ZIP. Серии фотографий можно объединить в MP4.

## Как назвать и экспортировать кадры

Дважды щёлкните по **подписи под фотографией** или выделите кадр и нажмите **F2**. Поле открывается на месте названия. **Enter** или щелчок вне поля сохраняет имя, **Esc** отменяет ввод. Доступны отмена и повтор. Предыдущее имя оригинала остаётся в каталоге для декодирования.

Для одного снимка нажмите «Скачать». Новое имя попадёт в файл с расширением выбранного формата. При пакетном экспорте файлы в папке или архиве получат имена кадров. Зарезервированные имена и запрещённые символы обрабатываются при записи. При совпадении имён появятся `Кадр.jpg`, `Кадр (2).jpg` и далее. Уже существующие файлы учитываются.

Для **серии в MP4** выберите фотографии, откройте «Экспорт», выберите MP4 и частоту кадров. На одну фотографию приходится один кадр. Снимки идут в порядке каталога и вписываются в 1920 × 1080 с сохранением пропорций. H.264 записывается без звука. Для нескольких кадров имя проекта становится именем фильма.

![Сравнение с оригиналом и чёрно-белой версией](docs/screenshots/compare.png)

## Скачать готовую версию

[Все релизы и контрольные суммы](https://github.com/AirDsgn/AirFrames/releases) · [Быстрый старт](QUICKSTART.md) · [Windows Desktop](desktop/README.md)

| Редакция | Скачать из последнего релиза | Запуск после распаковки |
| --- | --- | --- |
| **Windows Desktop** | [x64](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames-Windows-Desktop.zip) · [ARM64](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames-Windows-Desktop-ARM64.zip) | Оставьте `ffmpeg.exe` рядом с `AirFrames.exe`. Запустите `AirFrames.exe`. |
| Web / Localhost · Windows | [x64](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames-Windows.zip) · [ARM64](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames-Windows-ARM64.zip) | `AirFrames.exe` откроет редактор в системном браузере. Для остановки сервера используйте меню в трее. |
| Web / Localhost · macOS | [Intel и Apple Silicon](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames-macOS.zip) | Перенесите `AirFrames.app` в «Программы» и откройте его. |
| Web / Localhost · Linux | [x64](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames-Linux.tar.gz) · [ARM64](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames-Linux-ARM64.tar.gz) | Откройте `AirFrames` или запустите `./AirFrames`. |
| Один файл | [AirFrames.html](https://github.com/AirDsgn/AirFrames/releases/latest/download/AirFrames.html) | Откройте файл в актуальном Chrome или Edge. Доступность функций хранения и медиа зависит от браузера. |

В готовых сборках Python, Go и Node.js не требуются. **Windows Desktop** работает в отдельном окне WebView2 со значком на панели задач. Web / Localhost открывает привычный браузер на локальном адресе `http://localhost:3000/` и при занятом порте выбирает свободный. В файле `AirFrames/port.txt` внутри каталога настроек ОС сохраняется выбранный порт.

**Первый запуск.** Проверьте сумму архива по SHA256SUMS из того же релиза. У Windows-сборок нет подписи издателя. Если Windows SmartScreen показывает предупреждение и источник проверен, выберите «Подробнее» → «Выполнить в любом случае». У macOS-приложения локальная подпись без нотариального заверения. При блокировке проверенного приложения откройте «Системные настройки» → «Конфиденциальность и безопасность» → «Всё равно открыть». Глобально отключать защиту не нужно.

## Данные и производительность

Редактор хранит метаданные и правки в IndexedDB, локальные оригиналы и веса моделей в OPFS. Фотографии обрабатываются на этом компьютере. Браузер, Windows Desktop и автономный HTML имеют разные хранилища. Оставляйте исходные снимки на диске и сохраняйте один и тот же профиль для возврата к проектам.

Для проявки нужны WebGL 2 и поддержка вещественных буферов цвета. В браузере включите аппаратное ускорение. Для MP4 требуется H.264 в WebCodecs или комплектный FFmpeg в Windows Desktop. Команда экспорта в папку доступна при наличии File System Access API. Поддержка конкретной камеры и типа сжатия зависит от версии LibRaw.

Desktop объединяет совместимые этапы проявки в один проход и передаёт результат небольшого экспорта с поверхности WebGL кодировщику без промежуточного массива пикселей JavaScript. Для больших файлов и 16-битного TIFF используется обработка частями. При выводе серии в H.264 отдельно проверяются NVENC, QSV и AMF с резервным libx264.

## Запуск из исходного кода

Понадобятся Python 3.10+ и Go 1.25+. Для проверок и сборки релизов нужен Node.js 22+. Для первой сборки нужен доступ к реестру Go, для Desktop также нужен pip. Запускайте команды из корня проекта.

| Платформа | Команда |
| --- | --- |
| Windows Desktop | `.\start-desktop.bat` |
| Windows Web / Localhost | `.\start.bat` |
| macOS Web / Localhost | `sh ./start.command` |
| Linux Web / Localhost | `sh ./start.sh` |

На Windows требуется [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) для Desktop. На ARM64 используйте Windows 11 с поддержкой приложений x64 для комплектного FFmpeg. Само окно и сервер ARM64 работают нативно.

Облегчённый локальный запуск для разработки с Python выполняет `python3 server/serve.py --open`. Однофайловую версию можно собрать в каталоге `standalone/` командами `npm ci`, `python3 build.py` и `python3 verify.py build/AirFrames.html`.

**Сборка релиза.** Команда `python3 tools/build.py --release` собирает Web / Localhost для системы запуска. Для Windows используйте `py -3 tools/build.py --release`, для Windows Desktop добавьте `--desktop`. В `dist/release/` появятся архивы. Команда `benchmark_windows_gpu.bat` из Desktop проверяет реальный кодировщик на 30 синтетических кадрах Full HD и сохраняет результат в `%LOCALAPPDATA%/AirDsgn/AirFrames/benchmark.txt`.

[Release workflow](https://github.com/AirDsgn/AirFrames/actions/workflows/release.yml) запускается при отправке тега `v*` или вручную через **Run workflow** для `main`. Коммит с маркером `[release]` в `main` также запрашивает сборку текущей версии `v1.1.3`. Для следующей версии обновите версию в приложении и workflow. Задание сверяет цель существующего тега и отказывается переносить его на другой коммит.

## Устройство проекта

| Каталог | Назначение |
| --- | --- |
| `index.html`, `styles/`, `src/ui/` | Главный экран, полотно, карточки, инспектор и диалог экспорта |
| `src/core/`, `src/xmp/` | Каталог, история, имена файлов и пресеты |
| `src/engine/`, `src/shaders/`, `src/workers/` | Декодирование, цвет, детализация, экспорт фотографий и H.264 |
| `wasm/` | LibRaw, ONNX Runtime Web и модели. При сборке рантайм извлекается с проверкой SHA-256. |
| `runtime/`, `desktop/` | Локальный сервер Go, системные значки и окно Win32 с WebView2 |
| `tools/`, `standalone/`, `server/` | Упаковка приложений, однофайловый HTML и сервер разработки на Python |

[Архитектура](ARCHITECTURE.md) · [Шумоподавление](AI_DENOISE_RESEARCH.md) · [Воспроизведение проверок](tests/README.md) · [Галерея и авторы фотографий](docs/screenshots/README.md)

### Проверка

Для короткой проверки установите Python-пакеты `playwright` и `pillow`. Выполните `python -m playwright install chromium`. Для проверки MP4 понадобятся FFmpeg, ffprobe и Chromium с H.264. Переменная `CHROMIUM` позволяет указать путь к браузеру.

```sh
python3 tools/build.py --check
python3 tests/smoke.py
python3 tests/rename.py
python3 tests/sequence.py
```

Для отдельного теста обработчика Desktop используйте `python3 tools/build.py --desktop --os linux --check` на Linux или `py -3 tools/build.py --desktop --check` на Windows. Затем запустите `tests/rename.py` и `tests/sequence.py` с ключом `--desktop`. В Linux тест использует Chromium и тот же обработчик медиа. На Windows окно Win32 проверяет `AirFrames.exe --window-check`. Оба варианта должны быть собраны до запуска `tests/benchmark_short.py`.

На снимках экрана использованы фотографии [Daniel Buechele](https://www.flickr.com/photos/danielbuechele/6061409035/) и [Vultilion](https://www.flickr.com/photos/vultilion/6056698931/) по лицензии [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/). Фотографии уменьшены, к отдельным вариантам применена чёрно-белая обработка.

## О продукте / Автор

**AirFrames 1.1.3** · Автор — [Айрат](https://uiairat.ru) ([uiairat.ru](https://uiairat.ru)). Продукт создан с помощью **Astra 6.2–6.3**.

На главном экране наведите указатель на значок «О продукте» или закрепите карточку щелчком. Закройте её клавишей Esc или щелчком вне карточки. В Desktop сайт автора откроется в системном браузере.

[Лицензия MIT](LICENSE) · [Сторонние компоненты и условия распространения](THIRD_PARTY.md)
