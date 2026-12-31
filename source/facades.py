"""What is known about the buildings' fronts, for the windows build/facades.mjs draws on their walls, into
tiles/made/facades/, one file for each square of buildings (tiles/made/buildings):

    nix develop -c python3 source/facades.py

Each file is {"buildings": {EGID: [storeys, period, category, class]}}, from the federal register of buildings and
dwellings (GWR), for each building of the square that it lists as standing: its storeys, period of construction,
category and class (GASTW, GBAUP, GKAT, GKLAS; codes in its kodes_codes_codici.csv), 0 where it has none. The storeys
are with the ground floor (so an arcade is one) and the attic or a lower floor where somebody lives in it or it is heated, without cellars. The
Federal Statistical Office publishes it a canton at a time, updated each week, as one zip of some 120 MB.

Nothing here says where a building's windows are: the register doesn't have that."""
import csv, hashlib, io, json, sys, zipfile

from pack import unpack
from swissdata import MADE, fetch, write_index

CANTON = 'https://public.madd.bfs.admin.ch/be.zip'
STANDING = '1004'   # GSTAT: built, and still there
FIELDS = ('GASTW', 'GBAUP', 'GKAT', 'GKLAS')
SOURCES = {
    'GWR, the federal register of buildings and dwellings (storeys, period, use)': {
        'url': 'https://www.housing-stat.ch/de/madd/public.html',
        'licence': 'free use, the source to be named: Federal Statistical Office, federal register of buildings and dwellings'},
}


def read_register(path):
    """{EGID: (storeys, period, category, class)} for every standing building in the canton's zip."""
    found = {}
    with zipfile.ZipFile(path) as archive, archive.open('gebaeude_batiment_edificio.csv') as raw:
        for row in csv.DictReader(io.TextIOWrapper(raw, encoding='utf-8'), delimiter='\t'):
            if row['GSTAT'] == STANDING and row['EGID'].isdigit():
                found[int(row['EGID'])] = tuple(int(row[f]) if row[f].isdigit() else 0 for f in FIELDS)
    return found


def main():
    register = read_register(fetch(CANTON, 'gwr-be.zip'))
    out = MADE / 'facades'
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob('*.json'):
        old.unlink()
    squares, listed, missing = {}, 0, 0
    for path in sorted((MADE / 'buildings').glob('*.bin')):
        rows = {}
        for egid, _, _ in unpack(path):
            if egid in register:
                rows[str(egid)] = list(register[egid])
            elif egid:
                missing += 1
        listed += len(rows)
        data = json.dumps({'buildings': rows}, separators=(',', ':'), sort_keys=True).encode()
        (out / f'{path.stem}.json').write_bytes(data)
        squares[path.stem] = {'buildings': len(rows), 'bytes': len(data),
                              'sha256': hashlib.sha256(data).hexdigest()}
    print(f'{listed} buildings in the register, {missing} with an EGID it lists as not standing or not at all', file=sys.stderr)
    write_index('facades', squares, {'sources': SOURCES}, replace=True, folder=MADE)


if __name__ == '__main__':
    main()
