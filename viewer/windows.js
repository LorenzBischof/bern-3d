// The windows on the buildings' walls, drawn into the wall where build/facades.mjs put a grid of them. Nothing is
// added to the tiles but each wall corner's place in its grid, so every window is a few lines of the walls' shader.
//
// Close by, a window is an opening in a wall of some thickness: the view ray goes DEPTH m in to the frame, so that
// at a slant one sees the reveal at its side, the soffit from below and the sill from above, darker than the wall
// as they are in its shade; the frame, painted in one of a few usual colours (one for each building), for the old
// houses with a cross in it; the pane, which mirrors the sky above the horizon and the ground below it, more at a
// slant; for some a blind let down part of the way; a stone sill below the old houses' windows. At night some of
// the rooms behind are lit, more in the evening than after midnight, some of them across two windows; the shops on
// the ground floor until they close, and over an arcade its arches instead of windows.
//
// From afar, where a window is a few pixels, what is in a pixel is worked out as its share of window and pane (as
// the crossings' stripes in city.js are), so that the windows fade into the wall's mean colour rather than into a
// shimmer of dots, and their lights into a glow of the lit share of the rooms. Every size and share here is a guess
// of the usual kind: nothing says what any one window looks like.
import * as THREE from 'three';

const DEPTH = 0.16;       // m from the wall's face to the frame (a stone wall's are deeper, a new one's less)
const GLASS = 0.04;       // the panes' own colour by day, linear: dark, as a room behind glass is
const MIRROR = 0.06;      // the share of the sky that a pane mirrors, seen straight on (more at a slant, Schlick)
const FRAMES = ['#e9e6df', '#e9e6df', '#e9e6df', '#dcd6c8', '#e9e6df', '#3e4a40', '#59473a', '#4c4f52'];   // by variant
const FRAME_WIDTH = 0.07; // m
const BAR_SHADE = 0.25;   // the bars between the casements: this share of the frame's colour on the glass's
const DIM_FAR = 0.35;     // how bright a lit window is from afar, where it is a pixel or two, against close by
const FAINT = 0.75;       // how much fainter the windows are by day from afar, where they are a pixel or two
const SILL = '#d9d1c1';   // the old houses' stone sills, sandstone
const ROOM = '#ffb066';   // a lit room: warm white, at some 2700 K; some are cooler (LED)
const ROOM_COOL = '#dfe6ee';
const ROOM_POWER = 0.55;  // its light, as emissive radiance
const BLIND = '#cfc6b4';  // a blind, let down

// The share of homes with a lit window by the hour of the day in Bern, and of offices: a guess of the usual kind,
// as nobody measures it for a city (rooms are lit as people come home, and go dark as they go to bed).
const HOMES = [[0, 0.05], [5, 0.04], [6.5, 0.15], [8, 0.06], [16.5, 0.14], [18.5, 0.32], [21, 0.3], [23, 0.15], [24, 0.05]];
const OFFICES = [[0, 0.03], [6.5, 0.05], [8, 0.65], [17, 0.6], [19, 0.2], [21, 0.06], [24, 0.03]];
const SHOPS = [[0, 0.05], [7, 0.1], [8.5, 0.8], [19, 0.75], [20.5, 0.15], [24, 0.05]];
const share = (curve, hour) => {
  for (let i = 1; i < curve.length; i++) {
    const [h0, a] = curve[i - 1], [h1, b] = curve[i];
    if (hour <= h1) return a + (b - a) * (hour - h0) / (h1 - h0);
  }
  return curve.at(-1)[1];
};

const windowLook = {
  windowNight: { value: 0 },          // 0 by day, 1 at night: how much the lit rooms show
  windowShares: { value: new THREE.Vector3(0.1, 0.05, 0.1) },   // the lit share of homes, offices and shops now
  windowFrames: { value: FRAMES.map((c) => new THREE.Color(c)) },
  windowSill: { value: new THREE.Color(SILL) },
  windowBlind: { value: new THREE.Color(BLIND) },
  windowRoom: { value: new THREE.Color(ROOM) },
  windowRoomCool: { value: new THREE.Color(ROOM_COOL) },
};

// The hour in Bern (0 to 24) and how dark it is (0 to 1, as the street lamps have it).
export function setWindowTime(hour, night) {
  windowLook.windowNight.value = night;
  windowLook.windowShares.value.set(share(HOMES, hour), share(OFFICES, hour), share(SHOPS, hour));
}

const f = (v) => v.toFixed(3);

// Into the buildings' shader, before their colour is set (city.js), so that this comes after it: `cityWindow` is
// how much of the pixel is window, `cityPane` how much of it pane, which mirrors (`cityMirror` of it, less behind a
// blind), and the lit rooms are added as emissive light.
export function drawWindows(shader) {
  Object.assign(shader.uniforms, windowLook);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
      attribute vec2 _window;
      attribute vec4 _facade, _facade2;
      varying vec2 vWindow;
      varying vec4 vFacade, vFacade2;`)
    .replace('#include <begin_vertex>', `#include <begin_vertex>
      vWindow = _window; vFacade = _facade; vFacade2 = _facade2;`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
      varying vec2 vWindow;
      varying vec4 vFacade, vFacade2;
      uniform float windowNight;
      uniform vec3 windowShares, windowFrames[8], windowSill, windowBlind, windowRoom, windowRoomCool;
      // the share of [x - w/2, x + w/2] that is in [a, a + width) of each unit, for every x (w the pixel's size)
      float windowRun(float x, float a, float width) { return floor(x) * width + clamp(fract(x) - a, 0.0, width); }
      float windowShare(float x, float a, float width, float w) {
        return (windowRun(x + 0.5 * w, a, width) - windowRun(x - 0.5 * w, a, width)) / w;
      }
      // the share of [x - w/2, x + w/2] within [lo, hi]
      float windowWithin(float x, float lo, float hi, float w) {
        return clamp((min(x + 0.5 * w, hi) - max(x - 0.5 * w, lo)) / w, 0.0, 1.0);
      }
      // how much of a pixel aa m wide at p is within h of the middle
      float windowBox(vec2 p, vec2 h, float aa) {
        vec2 s = clamp((h - abs(p)) / aa + 0.5, 0.0, 1.0);
        return s.x * s.y;
      }
      float windowHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
    .replace('#include <color_fragment>', `#include <color_fragment>
      float cityWindow = 0.0, cityPane = 0.0, cityMirror = 1.0;
      vec3 cityWindowLight = vec3(0.0), cityPx = vec3(0.0), cityPy = vec3(0.0);
      if (vFacade.x > 0.5) {
        vec2 g = vWindow, gx = dFdx(g), gy = dFdy(g), w = max(abs(gx) + abs(gy), vec2(1e-4));
        float columns = floor(vFacade.x + 0.5), rows = floor(vFacade.y + 0.5), first = floor(vFacade2.x + 0.5);
        float code = floor(vFacade2.y + 0.5), variant = floor(code / 32.0), kind = mod(code, 32.0), style = mod(kind, 8.0);
        // the wall's number, as exactly the same in every pixel of it (it is interpolated across the triangle)
        float wall = floor(vFacade2.w + 0.5);
        float half_ = 0.5 * vFacade.z / 255.0, high = vFacade.w / 255.0, sill = vFacade2.z / 255.0;
        vec2 cell = floor(g);
        bool ground = cell.y < 0.5, shop = mod(floor(kind / 8.0), 2.0) > 0.5 && ground, arch = kind > 15.5 && ground;
        if (shop) { half_ = 0.42; high = 0.66; sill = 0.1; }
        float inGrid = windowWithin(g.x, 0.0, columns, w.x) * windowWithin(g.y, first, rows, w.y);
        vec3 wallColour = diffuseColor.rgb, frameColour = windowFrames[int(variant)];
        if (style > 1.5 && variant > 4.5) frameColour = windowFrames[7];   // newer frames: white, or grey metal
        // a blind, let down from the top as far as this share of the pane (none in most)
        float blindPick = windowHash(cell + vec2(wall * 2.71, 5.3));
        float blind = blindPick < 0.3 && !shop ? mix(0.15, 0.75, blindPick / 0.3) : 0.0;

        // from afar: the window's and the pane's share of the pixel, a mean of the blinds
        float far = smoothstep(0.25, 0.7, max(w.x, w.y));
        float outer = windowShare(g.x, 0.5 - half_, 2.0 * half_, w.x) * windowShare(g.y, sill, high, w.y);
        float pane = windowShare(g.x, 0.5 - half_ * 0.86, 1.72 * half_, w.x) * windowShare(g.y, sill + 0.07 * high, 0.86 * high, w.y);
        vec3 farColour = mix(wallColour, frameColour, outer - pane);
        farColour = mix(farColour, mix(vec3(GLASS), windowBlind, 0.08), pane);
        float window_ = outer, paneShare = pane, blindShare = 0.08, lightAt = 0.5;
        vec3 colour = farColour;

        // close by: in metres on the wall, measured off each opening's middle, and the view ray through the wall's thickness
        cityPx = dFdx(vCityWorld); cityPy = dFdy(vCityWorld);
        float det = gx.x * gy.y - gx.y * gy.x;
        if (far < 1.0 && abs(det) > 1e-12) {
          vec3 T = (cityPx * gy.y - cityPy * gx.y) / det, U = (cityPy * gx.x - cityPx * gy.x) / det;   // the wall's metres for a column, a storey
          float cw = length(T), sh = length(U);
          vec3 V = normalize(cameraPosition - vCityWorld), Tn = T / cw, Un = U / sh, N = normalize(cross(Tn, Un));
          if (dot(N, V) < 0.0) N = -N;
          float vn = max(dot(V, N), 0.08);
          vec2 m = vec2((fract(g.x) - 0.5) * cw, (fract(g.y) - sill - 0.5 * high) * sh);
          vec2 h = vec2(half_ * cw, 0.5 * high * sh);
          float aa = max(length(vec2(gx.x, gy.x)) * cw, length(vec2(gx.y, gy.y)) * sh);
          // where the ray meets the frame's plane, DEPTH m in; the opening there, the pane inside its frame
          vec2 q = m - vec2(dot(V, Tn), dot(V, Un)) * (DEPTH_M / vn);
          float hole = windowBox(m, h, aa), back = windowBox(q, h, aa);
          float fw = style > 1.5 ? 0.055 : FRAME_M;
          float glass = windowBox(q, h - fw, aa);
          // the bars between the casements, 6 cm: a little lighter than the glass, as they are seen against the
          // room behind, and gone as they get thinner than a pixel and a half: from afar they can't be told apart,
          // and would only flicker
          float bars = 0.0, barsShow = smoothstep(0.5, 1.5, 0.06 / aa);
          if (style < 0.5 && !shop) {
            // the old houses' windows: two casements and a fanlight, the bars between them
            bars = max(windowBox(q, vec2(0.03, h.y), aa), windowBox(q - vec2(0.0, h.y * 0.42), vec2(h.x, 0.03), aa));
          } else if (style > 0.5 && style < 3.5 && !shop && h.x > 0.7) {
            bars = windowBox(q, vec2(0.03, h.y), aa);   // two casements
          }
          bars *= barsShow;
          // the reveals: the soffit seen from below is in the lintel's shade, the sill's top in the light
          float revealShade = q.y > h.y ? 0.42 : q.y < -h.y ? 0.92 : 0.62;
          vec3 near = mix(wallColour, wallColour * revealShade, hole * (1.0 - back));
          near = mix(near, frameColour, hole * back * (1.0 - glass));
          // the pane, and a blind let down from its top, darker under the lintel's shade
          float inBlind = blind > 0.0 ? step(h.y - fw - 2.0 * (h.y - fw) * blind, q.y) : 0.0;
          float topShade = smoothstep(h.y - 0.5, h.y, q.y);
          near = mix(near, mix(vec3(GLASS), windowBlind * mix(1.0, 0.7, topShade), inBlind), hole * back * glass);
          near = mix(near, mix(vec3(GLASS), frameColour, BAR_SHADE), hole * back * glass * bars);
          // a stone sill under the old houses' windows, and its shade on the wall below
          if (style < 1.5 && !shop && !arch) {
            float stone = windowBox(m - vec2(0.0, -h.y - 0.04), vec2(h.x + 0.06, 0.04), aa);
            float under = windowBox(m - vec2(0.0, -h.y - 0.16), vec2(h.x + 0.04, 0.08), aa) * (1.0 - stone);
            near = mix(near, windowSill, stone * (1.0 - hole));
            near *= 1.0 - 0.18 * under * (1.0 - hole);
          }
          colour = mix(near, farColour, far);
          window_ = mix(hole, outer, far);
          paneShare = mix(hole * back * glass * (1.0 - 0.5 * bars), pane, far);
          blindShare = mix(inBlind * (1.0 - 0.5 * topShade), 0.08, far);
          lightAt = mix(clamp(q.y / max(2.0 * h.y, 1e-3) + 0.5, 0.0, 1.0), 0.5, far);
        }
        cityWindow = window_ * inGrid;
        cityPane = paneShare * inGrid;
        cityMirror = 1.0 - 0.7 * blindShare;
        // by day, the farther a wall, the fainter its windows: from afar a street's fronts are a faint texture, not
        // a grid of dark dots (their lights at night stay as they are)
        float faint = 1.0 - FAINT * smoothstep(0.12, 0.6, max(w.x, w.y));
        colour = mix(wallColour, colour, faint);

        // at night: rooms of one or two windows (as the building has them), some of them lit
        if (windowNight > 0.0) {
          float span = 1.0 + mod(variant, 2.0);
          vec2 room = vec2(floor(cell.x / span), cell.y);
          float lit = shop ? windowShares.z : style > 4.5 ? windowShares.y : windowShares.x;
          float pick = windowHash(room + vec2(wall * 7.13, wall * 3.71));
          // each room lit or not until a window is less than a pixel (a glow of their share only then, or the
          // wall would shimmer), and the farther, the dimmer: from afar a street at night is lit windows here and
          // there, not a lit wall
          float tiny = smoothstep(0.6, 1.4, max(w.x, w.y));
          float on = mix(step(pick, lit), lit, tiny) * mix(1.0, DIM_FAR, smoothstep(0.08, 0.8, max(w.x, w.y)));
          float tone = windowHash(room.yx + wall * 1.37 + 19.7), cool = step(0.92, windowHash(room + wall + 3.1));
          // a room's light is brightest at the window's top, where the ceiling is lit; a blind lets some through
          float glow = mix(mix(0.5, 1.0, tone), 0.5, far) * mix(0.7, 1.05, lightAt) * mix(1.0, 0.45, blindShare);
          cityWindowLight = cityPane * on * windowNight * glow * ROOM_POWER
            * mix(windowRoom, windowRoomCool * 0.65, cool * (1.0 - far));
        }
        cityMirror *= faint;
        if (!arch) diffuseColor.rgb = mix(wallColour, colour, inGrid);
        else {
          // over an arcade, its arches in place of the ground floor's windows: an opening as wide as most of a
          // column, round at the top (a column is some 2.8 m and a storey 3.8 m, so this ellipse is about a circle),
          // the arcade's shade behind it, and at night the shops' light in it
          vec2 a = vec2(fract(g.x) - 0.5, g.y);
          float d = a.y < 0.62 ? max(abs(a.x) - 0.4, -a.y) : length(vec2(a.x / 0.4, (a.y - 0.62) / 0.28)) * 0.4 - 0.4;
          float open = (1.0 - smoothstep(-0.5, 0.5, d / max(fwidth(d), 1e-4))) * inGrid;
          // the arcade's depth is in shade, darker under its vault; at night some of the shops in it are lit,
          // their windows low down, the vault above them dimmer
          float up = clamp(a.y / 0.9, 0.0, 1.0);
          diffuseColor.rgb = mix(wallColour, wallColour * mix(0.12, 0.05, up), open);
          float shopLit = mix(step(windowHash(vec2(cell.x, wall + 0.5)), windowShares.z), windowShares.z, far);
          cityPane = 0.0;
          cityWindow = open;
          cityWindowLight = open * windowNight * shopLit * ROOM_POWER * 0.28 * mix(1.0, 0.25, up)
            * mix(0.7, 1.0, windowHash(vec2(wall, cell.x + 9.1))) * windowRoom;
        }
      }`.replaceAll('DEPTH_M', f(DEPTH)).replaceAll('FAINT', f(FAINT)).replaceAll('DIM_FAR', f(DIM_FAR)).replaceAll('BAR_SHADE', f(BAR_SHADE)).replaceAll('FRAME_M', f(FRAME_WIDTH)).replaceAll('GLASS', f(GLASS))
      .replaceAll('ROOM_POWER', f(ROOM_POWER)))
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      if (cityWindow > 0.0) {
        if (cityPane > 0.0) {
          // the pane mirrors the sky above the horizon and the ground below it, more at a slant (Schlick)
          vec3 cityView = normalize(cameraPosition - vCityWorld);
          vec3 cityFace = normalize(cross(cityPx, cityPy));
          if (dot(cityFace, cityView) < 0.0) cityFace = -cityFace;
          float cityCos = clamp(dot(cityView, cityFace), 0.0, 1.0);
          float cityFresnel = MIRROR_SHARE + (1.0 - MIRROR_SHARE) * pow(1.0 - cityCos, 5.0);
          vec3 cityR = reflect(-cityView, cityFace);
          vec3 cityAround = mix(cityGround * 0.8, citySky, smoothstep(-0.12, 0.2, cityR.y));
          totalEmissiveRadiance += cityPane * cityMirror * cityFresnel * cityAround * 0.55;
        }
        totalEmissiveRadiance += cityWindowLight;
      }`.replaceAll('MIRROR_SHARE', f(MIRROR)));
}
