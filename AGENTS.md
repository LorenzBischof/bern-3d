# Adding objects and features

Apply changes across the dataset. Read docs/development.md on building and
checking the viewer. Keep the first view responsive and preserve coverage,
detail, shading and transitions as the camera moves.

- Compute static data in the build when the download cost permits. For repeated
  objects, share geometry and materials, instance by spatial chunk and check
  culling. Keep expensive preparation off the render path. Give preview tiles
  priority over optional assets.
- Index shared vertices where every attribute agrees. Keep splits at seams
  and discontinuities. See viewer/rails.js for flat faces and a byte attribute
  holding small integer codes. Compare the expanded triangles, attributes and
  bounds before and after a geometry optimization.
- Profile large texture uploads. See viewer/trees.js for decoding atlases with
  ImageBitmapLoader, including orientation, premultiplication and fallback.
  Check transparent edges, normals and distant mip levels.
- Measure the added requests, bytes, calls and triangles. Run tools/startup.mjs
  cold and tools/shots.mjs --frames=90 on the same views before and after.
  Include rotation and zoom both ways while new tiles arrive. Check the slowest
  frames and how many were loading. A tile outside the first view can cover the
  next turn. Verify parent coverage before changing sibling requests.
- Compare fixed shots with hold, including close and distant views of the
  addition. Repeat unchanged controls for noise. Run tools/smoke.mjs and
  keep software rendering working for CI. Use hardware for timing claims.
- Before pushing a change to viewer/, build/ or tiles/ from a machine with a GPU,
  run tools/gpu-check.mjs (docs/development.md, "Before pushing, on a GPU"). Look at the
  pictures that differ, and report its failures and warnings. Without a GPU, say
  that it wasn't run.

Lighting extensions can sample world position. Supply vCityWorld for new
non-water layers, including instance transforms. See viewer/lamps.js.
