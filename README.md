# Bern 3D

A 3D model of the city of Bern that runs in the browser, made from open data. The trams, buses and
trains follow the current timetable, and the sun and the weather are those in Bern right now.

**[Open the map](https://lorenzbischof.github.io/bern-3d/)**

![The old town of Bern in the bend of the Aare, with the hills behind](docs/images/old-town.jpg)

| | |
|---|---|
| ![The city from the north, with the Aare in front and the Alps behind](docs/images/alps.jpg) | ![A tram of line 9 at its stop, with its doors open](docs/images/tram.jpg) |
| ![The city at dusk](docs/images/dusk.jpg) | ![A tram under the street lamps at night](docs/images/night.jpg) |

You can [link to a place, a time of day or a kind of weather](docs/links.md).

## Development

To run it on your own computer, clone the repository and follow [docs/development.md](docs/development.md).
With [Nix](https://nixos.org/), after [getting the data](docs/development.md#building), `nix run` in the clone builds and serves
a part of the old town. There are also guides for [updating the data](docs/updating-data.md) and
for [using the city in your own three.js scene](docs/embedding.md).

## Contributing

Contributions are welcome, and so are reports of things that look wrong in the model. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Data sources

The data comes mainly from swisstopo, the City and Canton of Bern, © OpenStreetMap contributors and
opentransportdata.swiss. [All sources and their terms](docs/data-sources.md) are listed separately.

## License

The code is under the [MIT License](LICENSE). The data keeps the terms of its sources.
