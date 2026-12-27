# Интерфейс AirFrames

[Панель «Производительность»](performance.png) снята в Chromium при проверке версии 1.4.0. Числа относятся к стенду со SwiftShader. Инструкция для собственного ноутбука доступна [в руководстве для Intel Arc](../INTEL_155H.md).

[Команда «Автокорректировка»](auto-light.png) и [результат на серии из 175 снимков](dng-batch.png) сняты в Chromium. Использованы общедоступные образцы DNG из [raw.pixls.us](https://raw.pixls.us/) под [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Образцы № 3115, 7081 и 1479 проявлены в AirFrames 1.3.0. Серия составлена из повторяющихся кадров для воспроизводимого измерения скорости.

Файлы `dialog-*.png` сняты в Chromium с [синтетической серией](../../tests/metadata_fixtures.py). Окна часов, маршрутов и подбора пар записывает `tests/field_workflow.py`, параметры экспорта — `tests/metadata_export.py` и `tests/reconstruction.py`. Все названия сессий, поля EXIF и позиции в этом наборе заданы тестами.

[Главный экран и сведения о продукте](home.png) · [Отбор кадров](board.png) · [Пресеты Mono Magic](presets.png) · [Сравнение с оригиналом](compare.png)

Для демонстрации использованы два примера из набора изображений scikit-learn под лицензией [Creative Commons Attribution 2.0](https://creativecommons.org/licenses/by/2.0/).

| Пример | Источник | Изменения |
| --- | --- | --- |
| china.jpg | [danielbuechele · Flickr](https://www.flickr.com/photos/danielbuechele/6061409035/) | Изменён масштаб, в превью пресетов и сравнении показаны чёрно-белые варианты. |
| flower.jpg | [vultilion · Flickr](https://www.flickr.com/photos/vultilion/6056698931/) | Изменён масштаб, изображение показано на полотне и в миниатюре. |

