"""Reassemble oversize files from AirFrames ZIP parts after unpacking to one folder."""
import argparse
import json
import os
from pathlib import Path
import zlib


def join(manifest):
    # Trust the manifest's sibling name only. A path in its JSON must never
    # redirect a write outside the directory picked by the photographer.
    if manifest.is_symlink() or manifest.stat().st_size > 8192:
        raise ValueError(f'Недопустимый файл описания {manifest}')
    doc = json.loads(manifest.read_text(encoding='utf-8'))
    filename = manifest.name.removesuffix('.afparts.json')
    target = manifest.with_name(filename)
    if (not filename or filename in ('.', '..') or any(c in filename for c in '\\/:')
            or filename != doc['name'].rsplit('/', 1)[-1]
            or not 2 <= doc['parts'] <= 100000 or doc['bytes'] <= 0):
        raise ValueError(f'Проверьте описание {manifest}')
    if target.exists() or target.is_symlink():
        print(f'Уже существует, пропуск · {target}')
        return
    crc = size = 0
    stream = target.open('xb')
    try:
        with stream:
            for i in range(1, doc['parts'] + 1):
                part = manifest.with_name(f'{filename}.afpart-{i:05d}')
                if part.is_symlink() or not part.is_file():
                    raise FileNotFoundError(f'Не найдена часть {part}')
                with part.open('rb') as source:
                    for chunk in iter(lambda: source.read(1 << 20), b''):
                        size += len(chunk)
                        if size > doc['bytes']:
                            raise ValueError(f'Превышен указанный размер {filename}')
                        stream.write(chunk)
                        crc = zlib.crc32(chunk, crc)
            if size != doc['bytes'] or crc != doc['crc32']:
                raise ValueError(f'Ошибка проверки CRC или размера {filename}')
    except BaseException:
        target.unlink(missing_ok=True)
        raise
    print(f'Собрано и проверено · {target}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="Папка с распакованными частями ZIP")
    folder = parser.parse_args().folder.resolve(strict=True)
    if not folder.is_dir():
        parser.error("Укажите папку, куда распакованы все архивы.")
    count = 0
    for root, _, files in os.walk(folder, followlinks=False):
        for name in files:
            if name.endswith('.afparts.json'):
                join(Path(root) / name)
                count += 1
    if not count:
        print('Фрагментов нет. Файлы уже готовы к работе.')


if __name__ == '__main__':
    main()
