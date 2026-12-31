# Links

**Share** copies a link that saves the current camera position, date and time, and with them the weather, and keeps
the other options you opened the map with. The clock runs on from the saved time unless the link has `hold`. Take `date` and
`time` out of the link to show the city live.

Options go after a `#` in the address, joined with `&`, for example `#time=21:30&weather=rain`.

| Option | |
|---|---|
| `time=14:30` | start at this time (Bern time, seconds optional) |
| `date=2026-12-25` | on this day instead of today, for the sun and the timetable |
| `hold` | stop the clock |
| `weather=rain` | `rain`, `snow` or `none` instead of the forecast |
| `cam=x,y,z,x,y,z` | camera position, then the point it looks at, in metres: x east and z south of LV95 2 600 000 / 1 200 000, y up from 540 m |
| `transit=off` | no trams, buses or trains |
| `surfaces=off` | the ground in plain colours, without the grain of grass, gravel and asphalt |
