# Placing the city in your own scene

The viewer is a page over a set of three.js modules, and the modules work without the page: the city
can surround a building you have designed, a route, a game. The built site has each module at its
root (`city.js`, `transit.js`, …), beside the tiles, so they can also be imported from there. This
page works as it is, saved next to them in the built site:

```html
<!doctype html>
<meta charset="utf-8">
<style>body { margin: 0; } canvas { display: block; }</style>
<script type="importmap">
{
  "imports": {
    "three": "https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js",
    "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/",
    "3d-tiles-renderer": "https://cdn.jsdelivr.net/npm/3d-tiles-renderer@0.5.4/build/index.three.js"
  }
}
</script>
<body><script type="module">
import * as THREE from 'three';
import { createCity } from './city.js';
import { createAtmosphere, outdoorExposure, outdoorFlat, outdoorSun } from './atmosphere.js';
import { SITE, sunDirection, streetLighting, daylight } from './sky.js';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.toneMapping = THREE.AgXToneMapping;
renderer.setSize(innerWidth, innerHeight);
document.body.append(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 5, 60000);
camera.position.set(1650, 190, -120);
camera.lookAt(930, 1, 159);

const atmosphere = createAtmosphere(renderer);
scene.add(atmosphere.mountains);
new THREE.TextureLoader().load('mountain-relief.png', (relief) => atmosphere.setRelief(relief));
const city = createCity({
  url: new URL('tileset.json', location.href).href, camera, renderer,
  invalidate() {},                              // called when a new frame is worth drawing
  extend: (shader) => atmosphere.haze(shader),  // changes to every material of the city
});
scene.add(city.group);

// the light at a time
await atmosphere.compile();
const { dir, deg } = sunDirection(Date.now(), SITE), day = daylight(deg);
atmosphere.set(new THREE.Vector3(...dir), deg);
renderer.toneMappingExposure = outdoorExposure(day);
const sun = new THREE.DirectionalLight(atmosphere.sunColour, outdoorSun * atmosphere.sunShare);
sun.position.set(...dir);
scene.add(sun);
atmosphere.light(city, sun.intensity, outdoorFlat(day));
atmosphere.draw(renderer.toneMappingExposure);
scene.background = atmosphere.sky;
city.lamps.setNight(streetLighting(deg));
city.signals.setNight(1 - day);
city.setSun(new THREE.Vector3(...dir), deg);    // the buildings' shadows

renderer.setAnimationLoop(() => {
  camera.updateMatrixWorld();
  city.update();
  city.signals.setTime(Date.now() / 1000);   // the traffic signals' lights; true when one near the camera may have changed
  renderer.render(scene, camera);
});
</script>
```

The import map names the versions of three.js and 3DTilesRendererJS the modules are written for, those in
[`package.json`](../package.json). If you bundle the modules, install these versions from npm instead, and
copy `viewer/textures/` and `viewer/trees-unpack.js` next to the bundle: the modules look for both
beside themselves, through `import.meta.url`. [`viewer/main.js`](../viewer/main.js) is the complete
example, with weather and public transport.

What to know before you build on it:

- A city lives as long as the page. There is no `dispose()`: to take it off the screen, set
  `city.group.visible = false` and stop calling `city.update()`.
- A page that draws only when `invalidate` is called goes on calling `city.update()` while `city.loading`: the shadows
  are made a few squares at a time.
- There can be one city on a page, as its light, lamps and shadows are shared by all its materials.
- `city.tiles` dispatches `load-retry` each time a tile is asked for again after a failure in passing,
  and `load-error` once it has failed for good. Such a tile is tried again later, and the coarser
  square stays in its place.
- A strict content security policy has to allow `blob:` in `img-src`, `connect-src` and `worker-src`,
  as the trees' pictures and the workers for the trees and the tiles are loaded from such addresses, and
  `'wasm-unsafe-eval'` in `script-src`, as the tiles are decompressed by WebAssembly.

## Placing a model

The scene is in metres: x east, y up and z south of the Swiss grid's origin (LV95 2 600 000 /
1 200 000), 540 m above the sea. A model for LV95 `e`, `n` and the height `h` goes to
`(e - 2600000, h - 540, 1200000 - n)`. `createCity` takes two options for it:

| | |
|---|---|
| `hide` | a `Set` of federal building identifiers (EGID) as numbers: the buildings, with their front doors, that your model replaces |
| `frame` | a `THREE.Matrix4` from LV95 (east, north, height) to the scene, to turn and shift the city instead when your model has to keep axes of its own; give `sunDirection` and `createAtmosphere` the turn as `northAngle` |

For the inside of your model, `createRain` takes `dry`, a `THREE.Box3` in the scene in which no rain
or snow falls, and `rain.draw` a last argument `fade`, from 1 to 0 to take the rain out gradually.
The ground goes on under a hidden building. Where your model reaches below it, leave the ground out in
`extend`:

```js
extend: (shader, layer) => {
  atmosphere.haze(shader);
  if (layer === 'ground') shader.fragmentShader = shader.fragmentShader.replace('void main() {', `void main() {
    if (all(greaterThan(vCityWorld, vec3(-5.0, -20.0, -5.0))) && all(lessThan(vCityWorld, vec3(5.0, 0.0, 5.0)))) discard;`);
},
```

To find your way between the city and your own objects:

- `city.ground` lists the ground's meshes drawn now, to cast a ray at for the point under the pointer.
  A ray passes the buildings and the water by: their corners are only on the GPU.
- The city's meshes and the vehicles have `userData.outside` set to `true`, to tell them from yours.

Point lights in your scene don't light the city, as nothing in it would stop their light.

## Street lighting

[ewb](https://www.ewb.ch/angebot/aues-fuer-baern/oeffentliche-beleuchtung/wie-bern-ein-licht-aufgeht.php)
switches circuits in stages according to measured brightness. The viewer uses the sun's elevation
from 0° to −6° as a proxy for the aggregate transition at dusk and dawn. These are rendering
choices. The map has no circuit assignments, sensor readings or fixture photometry.
[Bern's lighting guidelines](https://www.bern.ch/themen/umwelt-natur-und-energie/larm/downloads-und-links/downloads/2020_Richtlinien%20fuer%20die%20oeffentliche%20Beleuchtung%20im%20Aussenraum.pdf/at_download/file)
inform the downward emission and warm light. The same model applies to all mapped lamps: a road
luminaire's, whose light reaches some 4 pole heights along the street or path nearest to the lamp and
less far behind it (`lampGround` in `viewer/lamps.js`). The street each lamp faces is worked out from the map by
`source/streetfurniture.py`. A lamp with neither within 15 m lights a round place.
Lamps close together share the light. Where the lamps are is ewb's,
and what holds each, a mast or a wire over the street, is told from where it is (`source/bernlamps.py`).
[Bern's 2022 trial](https://www.bern.ch/mediencenter/medienmitteilungen/aktuell_ptk/strassenbeleuchtung-wird-testweise-schon-ab-21-uhr-gedimmt)
had exceptions and does not establish a current dimming schedule for each street.

## Shadows

The buildings keep out the sun by day (`city.setSun`), from files the build makes (`build/shadows.mjs`,
`shadows/` in the site), which `viewer/sun.js` loads once it is day: the roofs' heights every 2 m for the whole city, and
within 200 m of the camera the buildings' shells, for straight edges. The trees throw theirs on the ground and vehicles, and within 200 m on buildings and tracks, by the same rules (`viewer/tree-shadows.js`).
Bridges, vehicles and the terrain throw no shadows, nor does a model placed in the city, while a building in `hide` still does, and keeps its place in the map below.
Each building is solid up to its roof, so the sun doesn't reach into an arcade or under a canopy.
By day, less of the sky's light reaches the lanes, the courtyards and the foot of the walls: `city.setSun` also loads a map of how
built on each place's surroundings are (`build/contact.mjs`, `viewer/contact.js`). Under a grey sky, give it 0 for the sun's altitude
and how light it is, 0 to 1, as its third argument (`viewer/main.js`).
Nothing stops the street lamps' light, which shows little: some houses are lit from the street at the back.

## Naming the sources

A page with the city in it has to name where the data comes from: see
[data sources and terms](data-sources.md). The footer of `viewer/index.html` names some and links to that list.
