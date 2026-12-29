"""The timetable for source/transit.py: the trips of the Swiss GTFS (opentransportdata.swiss)
that stop in the city's squares, each cut to the part from the stop before it comes in to the stop
after it leaves, with the days each runs on."""
import csv, datetime, http.client, io, re, sys, time, urllib.parse, zipfile
from collections import defaultdict

from swissdata import AGENT, fetch, to_lv95
from transit_vehicles import funicular

HOST = 'data.opentransportdata.swiss'

# GTFS route types (the extended ones the Swiss feed uses) by what drives them: the train lines
# (rail), the trams, the buses and the funiculars (those with a car in transit_vehicles.py). Lifts
# (1303), boats (1000) and aerial ropeways (1300) are left out.
MODES = {1400: 'funicular', **{t: 'rail' for t in (2, *range(100, 118))}, 900: 'tram', 0: 'tram',
         3: 'bus', 700: 'bus', 702: 'bus', 704: 'bus', 705: 'bus', 710: 'bus', 715: 'bus', 800: 'bus', 11: 'bus'}


def dataset():
    """The name of the current timetable's dataset. A year's starts in the middle of December."""
    today = datetime.date.today()
    year = today.year + (1 if today >= datetime.date(today.year, 12, 10) else 0)
    return f'timetable-{year}-gtfs2020'


PERMALINK = f'/dataset/{dataset()}/permalink'   # on HOST, leads to the newest timetable
SOURCE = {'url': f'https://opentransportdata.swiss/en/dataset/{dataset()}',
          'licence': 'opentransportdata.swiss terms of use, https://opentransportdata.swiss/en/terms-of-use/'}


def newest():
    """The file name of the newest timetable (gtfs_fp2027_20261219.zip), which the permalink leads to."""
    for wait in (5, 20, 60, None):
        try:
            conn = http.client.HTTPSConnection(HOST, timeout=60)
            conn.request('GET', PERMALINK, headers={'User-Agent': AGENT})   # Python's own is refused (403)
            answer = conn.getresponse()
            problem = f'HTTP {answer.status}'
            name = urllib.parse.urlsplit(answer.getheader('Location') or '').path.rsplit('/', 1)[-1]
            if re.fullmatch(r'[\w-]+\.zip', name):
                return name
        except (OSError, http.client.HTTPException) as e:
            problem = e
        if wait:
            time.sleep(wait)
    sys.exit(f'https://{HOST}{PERMALINK} leads to no timetable ({problem})')


def download():
    """The newest timetable, kept in ~/.cache/bern-3d/downloads."""
    return fetch(f'https://{HOST}{PERMALINK}', newest())


def table(z, name):
    with z.open(name) as f:
        yield from csv.DictReader(io.TextIOWrapper(f, encoding='utf-8-sig', newline=''))


def seconds(hms):
    h, m, s = hms.split(':')
    return int(h) * 3600 + int(m) * 60 + int(s)


def repeat(trips, frequencies, own={}):
    """Put each departure in place of the trips that frequencies.txt repeats: from its start_time on,
    every headway_secs (or `own`'s, by trip), before its end_time."""
    models = {}
    for r in frequencies:
        if r['trip_id'] in trips:
            models.setdefault(r['trip_id'], []).append(r)
    for trip_id, rows in models.items():
        trip = trips.pop(trip_id)
        first = trip['stops'][0][2]
        for r in rows:
            headway = own.get(trip_id) or int(r['headway_secs'])
            for start in range(seconds(r['start_time']), seconds(r['end_time']), headway):
                trips[f'{trip_id}@{start}'] = trip | {'headway': headway, 'stops': [
                    (s, arr - first + start, dep - first + start) for s, arr, dep in trip['stops']]}


def read(path, inside):
    """The trips through the area: `inside(e, n)` says whether a point is in it. Returns the feed's
    first day and number of days, the stops used ({id: (e, n, name, platform)}: the platform as
    the timetable names it, at a station the track's number, '2' or '12D-F'), and the trips, each
    {route, service, headsign, stops: [(stop, arrival s, departure s)]} (and `headway` s, if it is one
    of repeat()'s), with the routes and the
    days of each service (a set of day numbers from the first)."""
    z = zipfile.ZipFile(path)
    info = next(table(z, 'feed_info.txt'))
    first = datetime.datetime.strptime(info['feed_start_date'], '%Y%m%d').date()
    days = (datetime.datetime.strptime(info['feed_end_date'], '%Y%m%d').date() - first).days + 1
    agency = {r['agency_id']: r['agency_name'] for r in table(z, 'agency.txt')}
    routes = {}
    for r in table(z, 'routes.txt'):
        mode = MODES.get(int(r['route_type']))
        if mode and (mode != 'funicular' or funicular(agency.get(r['agency_id']))):
            routes[r['route_id']] = {'mode': mode, 'type': int(r['route_type']), 'line': r['route_short_name'],
                                     'operator': agency.get(r['agency_id'], r['agency_id'])}
    stops, near = {}, set()
    for r in table(z, 'stops.txt'):
        e, n = to_lv95(float(r['stop_lat']), float(r['stop_lon']))
        stops[r['stop_id']] = (e, n, r['stop_name'], r.get('platform_code') or '')
        if inside(e, n):
            near.add(r['stop_id'])
    trips = {}
    for r in table(z, 'trips.txt'):
        if r['route_id'] in routes:
            trips[r['trip_id']] = {'route': r['route_id'], 'service': r['service_id'], 'headsign': r['trip_headsign']}
    print(f'{len(near)} stops in the area, {len(trips)} trips in the feed', file=sys.stderr)

    # stop_times.txt (1.7 GB) in one pass: the feed gives each trip's stops one after the other
    kept, seen = {}, set()
    def close(trip_id, rows):
        if trip_id in seen:
            raise ValueError(f'stop_times.txt: the stops of {trip_id} are not together')
        seen.add(trip_id)
        if trip_id not in trips or not any(s in near for s, _, _, _ in rows):
            return
        rows.sort(key=lambda r: r[3])
        at = [i for i, row in enumerate(rows) if row[0] in near]
        a, b = max(at[0] - 1, 0), min(at[-1] + 1, len(rows) - 1)
        if b > a:
            # the times only of what is kept: the feed has 40 million
            kept[trip_id] = trips[trip_id] | {'stops': [(s, seconds(arr), seconds(dep)) for s, arr, dep, _ in rows[a:b + 1]]}
    with z.open('stop_times.txt') as f:
        rows, current = [], None
        reader = csv.reader(io.TextIOWrapper(f, encoding='utf-8-sig', newline=''))
        head = next(reader)
        trip, arr, dep, stop, seq = (head.index(k) for k in ('trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'))
        for r in reader:
            if r[trip] != current:
                if current is not None:
                    close(current, rows)
                rows, current = [], r[trip]
            rows.append((r[stop], r[arr], r[dep], int(r[seq])))
        if current is not None:
            close(current, rows)
    repeat(kept, table(z, 'frequencies.txt'), {t: funicular(routes[trip['route']]['operator'])[1] for t, trip in kept.items()
                                              if routes[trip['route']]['mode'] == 'funicular'})

    services = {t['service'] for t in kept.values()}
    on = defaultdict(set)
    for r in table(z, 'calendar.txt'):
        if r['service_id'] not in services:
            continue
        start = datetime.datetime.strptime(r['start_date'], '%Y%m%d').date()
        end = datetime.datetime.strptime(r['end_date'], '%Y%m%d').date()
        week = [r[d] == '1' for d in ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')]
        d = start
        while d <= end:
            if week[d.weekday()] and 0 <= (d - first).days < days:
                on[r['service_id']].add((d - first).days)
            d += datetime.timedelta(days=1)
    for r in table(z, 'calendar_dates.txt'):
        if r['service_id'] not in services:
            continue
        day = (datetime.datetime.strptime(r['date'], '%Y%m%d').date() - first).days
        if r['exception_type'] == '1' and 0 <= day < days:
            on[r['service_id']].add(day)
        elif r['exception_type'] == '2':
            on[r['service_id']].discard(day)
    used = {s for t in kept.values() for s, _, _ in t['stops']}
    return {'first': first, 'days': days, 'version': info['feed_version'], 'stops': {s: stops[s] for s in used},
            'trips': kept, 'routes': routes, 'services': on}
