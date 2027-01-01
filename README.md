# Bern 3D

A 3D model of the city of Bern that runs in the browser, made from open data. The trams, buses and
trains follow the current timetable, and the sun and the weather are those in Bern right now.

**[Open the map](https://lorenzbischof.github.io/bern-3d/)**

[![The old town of Bern in the bend of the Aare, with the hills behind](docs/images/old-town.jpg)](https://lorenzbischof.github.io/bern-3d/#cam=1650,190,-120,930,1,159&date=2026-12-25&time=10:30:00&weather=none)

| | |
|---|---|
| [![The city from the north, with the Aare in front and the Alps behind](docs/images/alps.jpg)](https://lorenzbischof.github.io/bern-3d/#cam=-900,520,-3900,900,0,0&date=2026-12-25&time=11:30:00&weather=none) | [![A tram of line 9 at its stop, with its doors open](docs/images/tram.jpg)](https://lorenzbischof.github.io/bern-3d/#cam=1006,25,-527,991,18.5,-503&date=2026-12-25&time=10:29:50&weather=none) |
| [![The city at dusk](docs/images/dusk.jpg)](https://lorenzbischof.github.io/bern-3d/#cam=1500,130,-500,900,47.5,62.5&date=2026-12-25&time=16:50:00&weather=none) | [![A tram under the street lamps at night](docs/images/night.jpg)](https://lorenzbischof.github.io/bern-3d/#cam=-4003,30,206,-3950,17,226&date=2026-12-25&time=17:39:52&weather=none) |

Click a picture to open its view. You can also [link to a place, a time of day or a kind of weather](docs/links.md) yourself.

Zooming, turning and tilting go about the point you touch:

| | Touch | Mouse | Touchpad |
|---|---|---|---|
| Move | drag with one finger | drag | click and drag |
| Zoom | pinch or double tap | wheel or double click | scroll or pinch |
| Turn | slide two fingers sideways, or twist them | drag with the right button | drag with Ctrl or Shift |
| Tilt | slide two fingers up or down | the same, up or down | the same, up or down |

The button at the bottom right flies to where you are and follows you, turning with your phone's compass, until you move the
map. Your position stays in the browser.

## Development

To run it on your own computer, clone the repository and follow [docs/development.md](docs/development.md).
With [Nix](https://nixos.org/), after [getting the data](docs/development.md#building), `nix run` in the clone builds and serves
a part of the old town. There are also guides for [updating the data](docs/updating-data.md) and
for [using the city in your own three.js scene](docs/embedding.md).

## Contributing

Contributions are welcome, and so are reports of things that look wrong in the model. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Data sources

The data comes mainly from swisstopo, the City and Canton of Bern, Energie Wasser Bern, © OpenStreetMap
contributors and opentransportdata.swiss. [All sources and their terms](docs/data-sources.md) are listed separately.

## License

The code is under the [MIT License](LICENSE). The data keeps the terms of its sources.
