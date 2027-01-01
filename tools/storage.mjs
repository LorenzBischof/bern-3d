// Installed before Three starts. Count requested storage once per GL handle,
// including hidden/cached objects. Never keep a handle alive for reporting.
export function installStorage() {
  const proto = WebGL2RenderingContext.prototype;
  const seen = new WeakMap();
  const totals = window.storageReport = {
    buffers: 0, textures: 0, renderbuffers: 0, targetTextures: 0, mipmaps: 0,
    allocations: 0, deletes: 0, unknownFormats: {}, unsupported: {},
  };
  function hook(name, observe) {
    const original = proto[name];
    proto[name] = function (...args) {
      const result = original.apply(this, args);
      observe(this, ...args);
      return result;
    };
  }
  function account(item, sign) {
    totals[item.kind] += item.bytes * sign;
    totals.mipmaps += item.mips * sign;
    if (item.target) totals.targetTextures += item.bytes * sign;
  }
  function store(object, kind, bytes, mips = 0) {
    if (!object) return;
    const old = seen.get(object);
    if (old) account(old, -1);
    else totals.allocations++;
    const item = { kind, bytes, mips, target: old?.target };
    seen.set(object, item);
    account(item, 1);
    return item;
  }
  for (const type of ['Texture', 'Buffer', 'Renderbuffer']) {
    hook('delete' + type, (_, object) => {
      const item = seen.get(object);
      if (item) {
        account(item, -1);
        seen.delete(object);
        totals.deletes++;
      }
    });
  }
  // Only query bindings on allocation, never on draws or bufferSubData.
  const bindings = new Map();
  for (const name of ['ARRAY_BUFFER','ELEMENT_ARRAY_BUFFER','UNIFORM_BUFFER','PIXEL_PACK_BUFFER',
    'PIXEL_UNPACK_BUFFER','COPY_READ_BUFFER','COPY_WRITE_BUFFER','TRANSFORM_FEEDBACK_BUFFER',
    'TEXTURE_2D','TEXTURE_CUBE_MAP','TEXTURE_3D','TEXTURE_2D_ARRAY','RENDERBUFFER']) {
    const binding = name.startsWith('TEXTURE_') ? name.replace('TEXTURE_', 'TEXTURE_BINDING_') : name + '_BINDING';
    bindings.set(proto[name], proto[binding]);
  }
  const bound = (gl, target) => gl.getParameter(bindings.get(target));
  hook('bufferData', (gl, target, data, usage, offset = 0, length) => {
    const stride = data?.BYTES_PER_ELEMENT ?? 1;
    store(bound(gl, target), 'buffers', typeof data === 'number' ? data :
      length ? length * stride : data.byteLength - offset * stride);
  });
  const sizes = new Map();
  for (const [bytes, names] of [
    [1, 'R8 RED'], [2, 'RG8 R16F R16UI DEPTH_COMPONENT16'], [3, 'RGB RGB8 SRGB8 DEPTH_COMPONENT24'],
    [4, 'RGBA RGBA8 SRGB8_ALPHA8 RG16F RG16UI RGBA8UI R32F R32UI R11F_G11F_B10F DEPTH24_STENCIL8 DEPTH_COMPONENT32F'],
    [6, 'RGB16F'], [8, 'RGBA16F RGBA16UI RG32F RG32UI DEPTH32F_STENCIL8'], [16, 'RGBA32F'],
  ]) for (const name of names.split(' ')) sizes.set(proto[name], bytes);
  function size(format) {
    if (sizes.has(format)) return sizes.get(format);
    totals.unknownFormats[format] = (totals.unknownFormats[format] ?? 0) + 1;
    return 0;
  }
  function texture(gl, target, levels, format, w, h, depth = 1) {
    const base = size(format) * (target === gl.TEXTURE_CUBE_MAP ? 6 : 1);
    const first = base * w * h * depth;
    let bytes = first;
    for (let i = 1; i < levels; i++) {
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      if (target === gl.TEXTURE_3D) depth = Math.max(1, depth >> 1);
      bytes += base * w * h * depth;
    }
    store(bound(gl, target), 'textures', bytes, bytes - first);
  }
  hook('texStorage2D', texture);
  hook('texStorage3D', texture);
  hook('framebufferTexture2D', (_, target, attachment, face, object) => {
    const item = seen.get(object);
    if (item && !item.target) {
      item.target = true;
      totals.targetTextures += item.bytes;
    }
  });
  function renderbuffer(gl, target, samples, format, w, h) {
    store(bound(gl, target), 'renderbuffers', size(format) * w * h * Math.max(1, samples));
  }
  hook('renderbufferStorageMultisample', renderbuffer);
  hook('renderbufferStorage', (gl, target, ...rest) => renderbuffer(gl, target, 1, ...rest));
  // Mutable storage defines faces and levels independently. A resize replaces
  // just the addressed face/level, including when the texture is attached.
  function image(gl, face, level, format, width, height, depth = 1) {
    const cube = face >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && face <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z;
    const object = bound(gl, cube ? gl.TEXTURE_CUBE_MAP : face);
    if (!object) return;
    const old = seen.get(object);
    const levels = old?.levels ?? new Map();
    const key = face + ':' + level;
    const bytes = size(format) * width * height * depth;
    const delta = bytes - (levels.get(key) ?? 0);
    levels.set(key, bytes);
    const item = store(object, 'textures', (old?.bytes ?? 0) + delta, (old?.mips ?? 0) + (level ? delta : 0));
    item.levels = levels;
    item.faces = old?.faces ?? new Map();
    if (!level) item.faces.set(face, { format, width, height, depth });
  }
  hook('texImage2D', (gl, face, level, format, w, h, source, ...rest) => {
    if (rest.length) image(gl, face, level, format, w, h);
    else image(gl, face, level, format, source.width, source.height);
  });
  hook('texImage3D', image);
  hook('generateMipmap', (gl, target) => {
    // Immutable textures already include all levels in texStorage.
    const faces = seen.get(bound(gl, target))?.faces;
    if (!faces) return;
    for (const [face, base] of faces) {
      let { width, height, depth } = base;
      for (let level = 1; Math.max(width, height, target === gl.TEXTURE_3D ? depth : 1) > 1; level++) {
        width = Math.max(1, width >> 1);
        height = Math.max(1, height >> 1);
        if (target === gl.TEXTURE_3D) depth = Math.max(1, depth >> 1);
        image(gl, face, level, base.format, width, height, depth);
      }
    }
  });
  for (const name of ['compressedTexImage2D','compressedTexImage3D']) {
    hook(name, () => totals.unsupported[name] = (totals.unsupported[name] ?? 0) + 1);
  }
}
