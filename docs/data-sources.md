# Data sources and terms

Anyone who publishes the city or something made from it has to name these sources.
`tiles/index.json` and `tiles/made/index.json` list the sources of each layer and of each square.

| Data | Source | Terms |
|---|---|---|
| Buildings the city's model lacks, the buildings outside the municipality, the Bundeshaus | swisstopo swissBUILDINGS3D 3.0 | © swisstopo, [open geodata terms](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices) |
| Municipal boundary | swisstopo swissBOUNDARIES3D | © swisstopo |
| Roof and ground colours, where the zebra crossings' stripes and the bus stops' zigzags lie, the lamps over the Wankdorfplatz | swisstopo SWISSIMAGE (WMS of geo.admin.ch) | © swisstopo |
| Buildings, bridges and structures, shelters | City of Bern, [3D city model](https://map.bern.ch/geoportal/#/produkt/3D_Stadtmodell), layers Gebäude, Kunstbauten and Unterstände | Source: Geodaten Stadt Bern. Free use with attribution |
| Terrain, fountain heights, trees' heights and crowns, the trees outside the register, the arcades' arches and floors, the passages' heights, which outlines are balconies and their floors, the slope of the cellars' doors, the decks and railings of bridges the city's model lacks, where the traffic signals' masts and arms are, places and sizes of small things in the streets, the street lamps' heights, barrier heights, the shape of the power lines' towers and how their wires hang, which platforms are over the tracks, the motorway's lines, dashes, hatching and arrows and the barriers between its carriageways, the kerbs on bridges | swisstopo swissSURFACE3D (2023, classified point cloud) | © swisstopo |
| Terrain under buildings, bridges and water | swisstopo swissALTI3D (2 m) | © swisstopo |
| Broadleaf and conifer trees | FOEN, [forest mix rate NFI](https://opendata.swiss/en/dataset/waldmischungsgrad-lfi) (Waldmischungsgrad LFI) | Source: Federal Office for the Environment FOEN. [Open use, source required](https://opendata.swiss/terms-of-use#terms_by) |
| Parking spaces' lines | City of Bern, [public parking spaces](https://opendata.swiss/en/dataset/parkplatze-offentlich) (Parkplätze öffentlich) | Source: Stadt Bern, Tiefbauamt. Open use, commercial use too, with the source named |
| Trees | City of Bern, [tree register](https://opendata.swiss/en/dataset/baumkataster1) (Baumkataster) | Source: Geodaten Stadt Bern. [Open use](https://opendata.swiss/terms-of-use#terms_open) |
| Tree models | Grown with [EZ-Tree](https://github.com/dgreenheck/ez-tree), with its leaves | © Daniel Greenheck, [MIT](../source/trees/LICENSE-ez-tree) |
| Bark, track ballast | [ambientCG](https://ambientcg.com/) Bark001–003, Rocks006 | [CC0](https://creativecommons.org/publicdomain/zero/1.0/) |
| Land cover, walls, the tunnels' and underpasses' openings, underground buildings, outdoor steps, fountains, the arcades' outlines and pillars, the passages through houses, the balconies and canopies, the cellars' stairs, kerbs the buses stop at, where the trams' tracks lie, where the lane lines go, the kerbs and islands the traffic signals stand on, the railway platforms | Canton of Bern, cadastral survey ([MOPUBE](https://geofiles.be.ch/geoportal/pub/download/MOPUBE/mopube.gpkg.zip)), its part over the city in `source/survey/` | Amtliche Vermessung vereinfacht © Amt für Geoinformation des Kantons Bern. Free use with the source named; [the terms](https://geofiles.be.ch/internet/geo/geodaten/agi-dv-nutzungsbedingungen-de.pdf) bind whoever gets it from here too |
| Surrounding terrain, mountain panorama | swisstopo swissALTIRegio, height profiles of geo.admin.ch | © swisstopo, see below |
| Watercourses and flow direction, the tunnels' lines and heights, outdoor stairs missing from the survey and OpenStreetMap, where the sports pitches' lines, goals and nets are, the radio masts and their heights, the railway platforms the survey lacks | swisstopo swissTLM3D | © swisstopo |
| Aare discharge | FOEN, station 2135 Bern-Schönau, [hydrodaten.admin.ch](https://www.hydrodaten.admin.ch/en/seen-und-fluesse/stations/2135) | Source: Federal Office for the Environment FOEN |
| Weirs, drops, bed widths and banks | FOEN, Ökomorphologie Stufe F, [opendata.swiss](https://opendata.swiss/de/dataset/okomorphologie-stufe-f-abschnitte) | Source: Federal Office for the Environment FOEN |
| Weirs, dams and waterfalls | OpenStreetMap ([Geofabrik](https://download.geofabrik.de/europe/switzerland.html)'s extract) | © OpenStreetMap contributors, ODbL |
| Timetable, where the bus stops are | [opentransportdata.swiss](https://opentransportdata.swiss/en/terms-of-use/) (GTFS) | Published under its terms |
| The funiculars' sizes, slopes and platforms | Operators' data sheets: [Gurtenbahn](https://bahnonline.ch/wp-content/uploads/2024/05/Factsheet-neue_Gurtenbahn-Bern_5-24.pdf) and that of the short one in the city | Figures only |
| Storeys, period and use of each building, for the windows | Federal Statistical Office, [federal register of buildings and dwellings](https://www.housing-stat.ch/de/madd/public.html) (GWR), the canton's public download | Free use with the source named: Federal Statistical Office, federal register of buildings and dwellings |
| Front doors (where the entrances are) | swisstopo, [official building address directory](https://www.swisstopo.admin.ch/en/official-directory-of-building-addresses) (amtliches Gebäudeadressverzeichnis) | © swisstopo, [open geodata terms](https://www.swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices) |
| Transit routes, which of the survey's outlines are arcades ("Lauben"), railway, tram and funicular tracks, the park railway, the toboggan run, the lookout tower, zebra crossings, lane lines, street furniture, power lines, the radio masts swissTLM3D lacks, floodlights, railway signals and buffer stops, what the ground is made of (streets, paths, sports pitches, running tracks, playgrounds), the fountains the survey lacks, outdoor stairs and handrails missing from the survey, which crossings and stops have traffic signals, the street lamps ewb has not, walls, fences and hedges | OpenStreetMap | © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright) |
| Street lamps | Energie Wasser Bern (ewb), the lights on its [map for reporting a broken one](https://www.ewb.ch/angebot/aues-fuer-baern/oeffentliche-beleuchtung/defekte-beleuchtung-melden.php) | © Energie Wasser Bern, which names no terms of use for them |
| The traffic signals' sizes, colours and order of lights, and where a mast belongs, also a street lamp's | City of Bern, [Handbuch Lichtsignalanlagen](https://www.bern.ch/themen/planen-und-bauen/bern-baut/arbeitshilfen/handbuch-lichtsignalanlagen) V 2.1 | Rules and figures only |
| That an arcade's ceiling is over its arches, and the cellars' doors | City of Bern, [Praxisblätter Altstadt](https://www.bern.ch/themen/planen-und-bauen/baubewilligung/unesco-managementplan-praxisblaetter-architektur) "Lauben und Schaufenster", "Kellerabgänge" | Rules only |
| The bollards' sizes and colours | City of Bern, [Normalien](https://www.bern.ch/bernbaut) C 2.5.7, 2.7.10 and 2.8.1 | Figures only |
| Rain, snow and wind | [Open-Meteo](https://open-meteo.com/), fetched by the page | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), Weather data by Open-Meteo.com |
| Three sculptures (Mosesbrunnen, Kindlifresserbrunnen, Zähringer-Denkmal) | Photo scans from Sketchfab, through the [Objaverse 1.0](https://huggingface.co/datasets/allenai/objaverse) mirror: two by Somniacs - Birdly, one by w.bonato (now on [Zenodo](https://zenodo.org/records/10328430)); author and source of each in `tiles/index.json` | The Birdly scans [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), the other [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the files in `tiles/sculptures/` and what the tiles make of them are adapted (placed, cut, simplified, a smaller texture) under the same licence, so the two fountains may not be used commercially |
| Water normal maps | three.js Water2 example | © three.js authors, [MIT](https://github.com/mrdoob/three.js/blob/dev/LICENSE) |

swissALTIRegio source credits: Bundesamt für Landestopografie swisstopo; Tarquini S., I. Isola,
M. Favalli, A. Battistini, G. Dotta (2023). TINITALY, a digital elevation model of Italy with a
10 meters cell size (Version 1.1). Istituto Nazionale di Geofisica e Vulcanologia (INGV).
[DOI](https://doi.org/10.13127/tinitaly/1.1); DGM Österreich, [geoland.at](https://www.geoland.at/);
DGM1, Bayerische Vermessungsverwaltung – [www.geodaten.bayern.de](https://www.geodaten.bayern.de/);
DGM1, Baden-Württemberg: LGL, [www.lgl-bw.de](https://www.lgl-bw.de/), dl-de/by-2-0;
RGEAlti, Institut National de l’information géographique et forestière, données originales
téléchargées sur [geoservices.ign.fr/rgealti](https://geoservices.ign.fr/rgealti#telechargement5m),
mise à jour du juillet 2023.

`transit.bin`, `transit-network.npz`, `rails.bin`, `signals.bin`, `tiles/signals.json`, `tiles/street-items.json`, `tiles/arcades.json`, `tiles/bridges.json`, `tiles/guard-rails.json`, `tiles/made/structures`, `masts.bin`, `tiles/masts.json`, `tiles/made/furniture`, `tiles/fountains`, `tiles/sports.json`, `tiles/crossings`, `tiles/markings`, `tiles/water/weirs.json` and the crossings' stripes, lane
lines, sports pitches' lines, materials and walls in `tiles/made/ground` contain data derived from OpenStreetMap and are available under the
[ODbL](https://opendatacommons.org/licenses/odbl/). So are the lamps in `lamps.bin` that ewb has not
and the streets the lamps face; most lamps are ewb's.
