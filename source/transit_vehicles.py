"""Which vehicle runs a trip, for source/transit.py. The timetable doesn't say: this is by the
operator, the kind of line and the line, from the operators' published fleet allocations; where a line has more than one kind, the trip's hash picks one. Each is
'model livery units', the model's name in the viewer's vehicles.js."""

# BERNMOBIL's buses by line, as bernmobil.ch has them for the timetable from 13 December 2026, but 11, 12 and 20 from
# photos of 2026, 26, 30 and 160 from when the midibuses were bought (2017). 16, 31 and 32 have the Irizar only in part;
# the other kind there is a guess. The lines not named (15, the night lines) have the articulated Volvo.
BERNMOBIL = {'10': ['lightram-2'], '11': ['swisstrolley'], '12': ['swisstrolley'], '20': ['lightram'],
             '17': ['lightram-19'], '19': ['irizar-18'], '21': ['irizar-18'],
             '22': ['irizar-12'], '27': ['irizar-12'], '28': ['irizar-12'], '29': ['irizar-12'],
             '16': ['irizar-12', 'citaro-k'], '31': ['irizar-12', 'volvo-12'], '32': ['irizar-12', 'volvo-12'],
             '26': ['citaro-k'], '30': ['citaro-k'], '160': ['citaro-k']}
# BLS's S-Bahn lines by unit: the double-deck MUTZ, and the single-deck MIKA and NINA
BLS = {'S1': 'mutz', 'S3': 'mutz', 'S31': 'mutz', 'S6': 'mutz', 'S2': 'mika', 'S4': 'mika', 'S5': 'nina',
       'S44': 'nina', 'S52': 'nina', 'S51': 'mutz', 'S11': 'mutz', 'S22': 'mutz'}

# the funiculars by the first word of their operator's name: their car, uphill and downhill (its cabin or doors
# stand upright, so they lean the other way in it), and the s between departures where the timetable has the shortest possible instead of the operator's own
FUNICULARS = {'Gurtenbahn': (('gurtenbahn-up-{} gurtenbahn 1', 'gurtenbahn-down-{} gurtenbahn 1'), None),
              'Drahtseilbahn': (('dmb-up dmb 1', 'dmb-down dmb 1'), 180)}


def funicular(operator):
    """FUNICULARS' entry, or None."""
    return FUNICULARS.get(operator.split()[0]) if operator else None


def vehicle(route, trip, h):
    op, mode, line, kind = route['operator'], route['mode'], route['line'], route['type']
    if mode == 'funicular':
        # the platform where they pass is between the tracks (photos), so each of the two cars opens its doors
        # there on its own side: car 0 is on the right-hand track going up
        return funicular(op)[0][0 if trip['climbs'] else 1].format('left' if trip['climbs'] == (trip['car'] == 0) else 'right')
    if mode == 'miniature':
        return f'park-{trip["train"]} park 1'
    if mode == 'tram':
        return ('tramlink' if h % 2 else 'combino') + ' bernmobil 1'
    if mode == 'bus':
        if op.startswith('Städtische Verkehrsbetriebe Bern'):
            models = BERNMOBIL.get(line, ['volvo-18'])
            return f'{models[h % len(models)]} bernmobil 1'
        if op.startswith('PostAuto'):
            return 'citaro-g postauto 1'
        if 'RBS' in op:
            return 'citaro-g rbs 1'
        return 'citaro-g white 1'
    # trains
    if op.startswith('Regionalverkehr Bern-Solothurn'):
        return 'worbla rbs 2' if kind == 106 else 'worbla rbs 1'
    if op.startswith('BLS'):
        if kind == 109:
            return f'{BLS.get(line, "mutz")} bls 1'
        return 'mutz bls 2'
    if op.startswith('Schweizerische Bundesbahnen'):
        if kind in (101, 102):
            return 'ic2000 sbb 1'
        return 'fv-dosto sbb 1'
    return 'ic2000 sbb 1'
