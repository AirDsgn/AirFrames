# Компоненты AirFrames и уведомления правообладателей

Редактор загружает перечисленные исполняемые зависимости с локального сервера. Никакие модели или фотографии с удалённых адресов при штатной работе не запрашиваются. Ссылки в документации служат для проверки версий и самостоятельной сборки.

## Декодирование и цвет

|Проект|Роль и версия|Включённые уведомления|
|---|---|---|
|[LibRaw](https://github.com/LibRaw/LibRaw/tree/81b02b2d1a20fccdf6cc957fe4a689671be37554)|0.23.0-Snapshot202611, извлечение, баланс и интерполяция данных камеры в WebAssembly. В этом комплекте используется вариант лицензирования CDDL 1.0|[COPYRIGHT](licenses/COPYRIGHT), [CDDL](licenses/LICENSE.CDDL), [неизменённые исходники LibRaw](wasm/src/libraw.tar.gz)|
|[Independent JPEG Group](https://ijg.org/)|JPEG 9f, декодирование потоков в составе поддерживаемых форматов|[README IJG](licenses/ijg.txt)|
|[zlib](https://zlib.net/)|1.3.1|[zlib](licenses/zlib.txt)|
|[libpng](https://github.com/pnggroup/libpng)|1.6.55, включая 16 бит|[PNG Reference Library](licenses/libpng.txt)|
|[LibTIFF](https://libtiff.gitlab.io/libtiff/)|4.7.1, 8 и 16 бит|[LibTIFF](licenses/libtiff.md)|
|[Little CMS](https://littlecms.com/)|2.17, разбор ICC и профильные преобразования|[MIT](licenses/lcms.txt)|
|[exifr](https://github.com/MikeKovarik/exifr)|7.1.3, EXIF и временные миниатюры|[MIT](licenses/exifr.txt)|

This software is based in part on the work of the Independent JPEG Group.

[Чтение полос lossless JPEG](wasm/src/dng_stream.hpp) и [вариант AHD для WebAssembly SIMD](wasm/src/dng_ahd.hpp) входят в исходники декодера начиная с AirFrames 1.3.0. Для AHD использованы правила вычислений и обработки границ [LibRaw](https://github.com/LibRaw/LibRaw/blob/81b02b2d1a20fccdf6cc957fe4a689671be37554/src/demosaic/ahd_demosaic.cpp), © 2019–2026 LibRaw LLC и © 1997–2018 Dave Coffin. Код в `dng_ahd.hpp` предоставляется по [CDDL 1.0](licenses/LICENSE.CDDL). В AirFrames добавлены отдельные буферы компонентов Lab, векторное сравнение соседей и подсчёт суммы по столбцам. Исходный архив LibRaw собирается без изменений.

Под той же лицензией [CDDL 1.0](licenses/LICENSE.CDDL) распространяются [масштабирование отсчётов сенсора](wasm/src/dng_plane.hpp) и [WGSL-реализация AHD](src/engine/bayer-kernel.js). Они используют алгоритмы LibRaw, © 2019–2026 LibRaw LLC и © 1997–2018 Dave Coffin. В AirFrames добавлены векторная обработка одной плоскости, вычисления по перекрывающимся областям и предварительное вычисление таблиц Lab. Исходники изменённых файлов доступны в репозитории, архивах приложений и в комплекте лицензий автономного HTML.

[Исходный код обёртки](wasm/src/decoder.cpp), [адаптер чтения по страницам](wasm/src/file_stream.hpp) и [скрипт сборки](wasm/src/build.sh) поставляются с декодером. Скрипт содержит точные адреса исходников и SHA-256 входных архивов. Для пересборки нужен Emscripten 4.0.23, Bash, Python 3, GNU make, curl, tar и обычный инструментарий GNU. Активируйте окружение SDK и из корня AirFrames вызовите `bash wasm/src/build.sh /абсолютный/путь/к/рабочему/каталогу`. Рабочий каталог предусмотрен для промежуточных файлов сборки. Воспроизводить эту сборку для начала работы с редактором не требуется.

Встроенный [sRGB.icc](assets/sRGB.icc) создан через Little CMS, описание `sRGB built-in`, строка авторских прав `No copyright, use freely`. Профиль включается в TIFF, создаваемый редактором.

Рантайм WebAssembly включает компоненты Emscripten и LLVM. Исходные тексты уведомлений находятся в [Emscripten](licenses/emscripten.txt), [AUTHORS](licenses/emscripten-authors.txt), [musl](licenses/musl.txt), [libc++](licenses/libcxx.txt), [libc++abi](licenses/libcxxabi.txt), [compiler-rt](licenses/compiler-rt.txt), [libunwind](licenses/libunwind.txt) и [LLVM libc](licenses/llvm-libc.txt).

## Инференс

В `wasm/ort` включены локальные модули [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) 1.24.3, включая провайдеры WASM SIMD и WebGPU. Сохранены [лицензия Microsoft MIT](licenses/onnxruntime.txt) и [уведомления о зависимостях](licenses/onnx-third-party.txt).

AirFrames S и D обучены для этой поставки на синтетических данных. В архиве находятся их веса, код обучения и описание проверки. Сторонние модели в `tests/network_zoo.py` использовались для отдельного исследования. Их графы, внешние веса, PyTorch, Spandrel и исследовательское окружение Python в приложение не включены. Ссылки на источники и воспроизведение приведены в [руководстве по тестированию](tests/README.md).

## Интерфейс

- [Inter](https://rsms.me/inter/) распространяется по [SIL Open Font License 1.1](licenses/inter-OFL.txt). В комплекте локальные вариативные WOFF2 для латиницы и кириллицы.
- Набор контурных значков составлен из [Lucide](https://lucide.dev/) 0.577.0, включая элементы Feather. Условия [ISC и MIT](licenses/lucide-static.txt).
- Логотип и иллюстрация пустого проекта адаптированы из предоставленного AirNotes. Десять документов Mono Magic V1…V10 в `src/xmp/presets` включены в исходном виде. Их включение не меняет права авторов.
- Названия камер, Adobe, Lightroom и Camera Raw используются для обозначения форматов, пресетов и совместимости. Продукт использует собственную обработку изображений.

## Сервер

Код приложения распространяется по [лицензии MIT](LICENSE). Условия сторонних компонентов сохраняются. В состав программы запуска входят [стандартная библиотека Go](licenses/go.txt), [PureGo](licenses/purego.txt), [godbus](licenses/dbus.txt) и [golang.org/x/sys](licenses/sys.txt). В [go.sum](runtime/go.sum) зафиксированы контрольные суммы зависимостей. Генератор Windows-ресурсов go-winres используется при сборке.

## Контроль двоичных файлов

|Файл|SHA-256|
|---|---|
|`wasm/libraw.mjs`|`852ab61b4e1968de81f4e3a4dfa72be252853acd1945de74b0fa485f48f90fe0`|
|`wasm/libraw.wasm`|`bfd9ec9b0e085be747f141b6bb211c344e92cbd6c247e32d212973243cec10e2`|
|`wasm/src/libraw.tar.gz`|`83626bd442484611d6c1e525858e3e3dc8e61b844e65b6498ec11b9a99963636`|
|`wasm/airframes-s.onnx`|`a0aa4718d374e7c3878a8a4a7143a7c4630b43d2c4c3675cb421248a61e3ce47`|
|`wasm/airframes-d.onnx`|`f5be807fded8e7f58785a0506c9646be825562887c9d56316eb4bc59fd5699ce`|
|`assets/sRGB.icc`|`b038f2d412571de5f99075ff581d0eb4d191f16006ed6d20b37b7aa6d8db5781`|

## Windows Desktop

- [go-webview2](https://pkg.go.dev/github.com/wailsapp/go-webview2@v1.0.23) и загрузчик WebView2. См. [лицензию библиотеки](licenses/go-webview2.txt) и [условия загрузчика](licenses/webviewloader.txt). Установленная в системе среда Microsoft Edge WebView2 поставляется Microsoft отдельно.
- Редакция Desktop запускает отдельный неизменённый процесс `ffmpeg.exe` версии 7.1, полученный из [imageio-ffmpeg 0.6.0](https://pypi.org/project/imageio-ffmpeg/0.6.0/). [GPLv3](licenses/ffmpeg-gpl3.txt) · [исходники FFmpeg 7.1](https://ffmpeg.org/releases/ffmpeg-7.1.tar.xz) · [сборка 7.1 Essentials от Gyan](https://www.gyan.dev/ffmpeg/builds/) · [пакет и скрипты imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg/tree/v0.6.0). Конфигурацию конкретной копии показывает `ffmpeg.exe -buildconf`. В `tools/native_tools.py` закреплены контрольные суммы пакета и программы. Для повторного распространения учитывайте условия всех включённых в FFmpeg библиотек.
