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
# BERNMOBIL's trams by line, from dated photos of 2026 (captions with line and number): which run on a line, and roughly how
# often. The five-module Combino is on 3, the two-way Tramlink on 6.
TRAMS = {'3': ['combino-5'], '6': ['tramlink'], '7': ['combino', 'combino', 'tramlink', 'tramlink-1'],
         '8': ['combino', 'combino', 'tramlink', 'combino-7'], '9': ['combino', 'combino', 'tramlink-1', 'tramlink']}
# BLS's lines by unit, as bls.ch names them on each unit's page (2026), and how many are coupled: two where the train
# is split on its way (its headsign has two places), and on the long-distance lines of the MUTZ (a guess)
BLS = {'S1': 'mutz', 'S11': 'mutz', 'S3': 'mutz', 'S31': 'mutz', 'S2': 'mika', 'S4': 'mika', 'S6': 'mika',
       'S5': 'nina bls 2', 'S52': 'nina bls 2', 'S22': 'nina', 'S46': 'nina', 'S44': 'loetschberger bls 2',
       'IR17': 'mutz bls 2', 'IR65': 'mutz bls 2', 'IR66': 'mika-re', 'RE1': 'mika-re bls 2', 'RE7': 'mika-re',
       'RE11': 'mika-re', 'RE12': 'loetschberger'}
# RBS's by rbs.ch, which has the Seconda and the NExT on the S8, the NExT on the RE5 and the Worbla on the S7 and S9
RBS = {'RE5': ['next rbs 2'], 'S8': ['seconda', 'next'], 'S7': ['worbla'], 'S9': ['worbla']}
# SBB's by the line, from the make-up it planned for each train number in 2026 (data.sbb.ch, jahresformation), joined to
# the timetable's train numbers at Bern: what most of a line's trains are, without the coaches added at busy times. SOB's IR35 has
# SBB's units there too, but for a few of its own (Traverso), not drawn. A hauled train has its locomotive in front
# or, `-r`, at the back: which way round isn't in the data, so half of them each
SBB = {'IC1': ['fv-dosto'], 'IC6': ['ic2000-8', 'ic2000-8r'] * 3 + ['ew4', 'ew4-r'], 'IC61': ['ic2000-8', 'ic2000-8r'], 'IC8': ['ic2000', 'ic2000-r'],
       'IC81': ['ic2000', 'ic2000-r'], 'IC': ['fv-dosto', 'fv-dosto', 'ew4', 'ew4-r'], 'EC': ['astoro'], 'ICE': ['ice4 db 1'], 'IR16': ['ir16', 'ir16-r'],
       'IR15': ['fv-dosto'], 'IR35': ['ir-dosto'], 'IR17': ['ir-dosto'], 'IR65': ['flirt'], 'RE9': ['flirt']}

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
        models = TRAMS.get(line, ['combino'])
        return f'{models[h % len(models)]} bernmobil 1'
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
        models = RBS.get(line, ['worbla'])
        return named(models[h % len(models)], 'rbs')
    if op.startswith('BLS'):
        return named(BLS.get(line, 'mutz' if kind == 109 else 'mika-re'), 'bls')
    if op.startswith('Transports publics fribourgeois'):
        return 'flirt-tpf tpf 1'
    models = SBB.get(line, ['fv-dosto'])
    return named(models[h % len(models)], 'sbb')


def named(model, livery):
    """'model livery units' of a model that has only its name: in this livery, one unit."""
    return model if ' ' in model else f'{model} {livery} 1'
