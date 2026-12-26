import assert from 'node:assert/strict';
import test from 'node:test';
import { installStorage } from './storage.mjs';

test('storage follows handles, face replacement, mips, samples and deletion', () => {
  class GL {
    getParameter() { return this.object; }
    bufferData() {}
    texStorage2D() {}
    texImage2D() {}
    generateMipmap() {}
    framebufferTexture2D() {}
    renderbufferStorageMultisample() {}
    deleteTexture() {}
  }
  Object.assign(GL.prototype, { RGBA8: 1, TEXTURE_CUBE_MAP: 2, TEXTURE_2D: 3 });
  globalThis.WebGL2RenderingContext = GL;
  globalThis.window = {};
  installStorage();
  const gl = new GL(), totals = window.storageReport;
  gl.object = {};
  gl.bufferData(0, new Uint16Array(10), 0, 2, 5);
  assert.equal(totals.buffers, 10);
  gl.bufferData(0, 20);
  assert.equal(totals.buffers, 20);
  gl.object = {};
  gl.texStorage2D(2, 3, 1, 4, 4);
  assert.equal(totals.mipmaps, 6 * 5 * 4);
  assert.equal(totals.textures, 6 * 21 * 4);
  gl.deleteTexture(gl.object);
  assert.equal(totals.mipmaps, 0);
  gl.object = {};
  for (const width of [5, 10]) {
    gl.texImage2D(3, 0, 1, width, 2, 0, 0, 0, null);
    gl.framebufferTexture2D(0, 0, 3, gl.object);
  }
  assert.equal(totals.targetTextures, 80);
  assert.equal(totals.textures, 80);
  gl.generateMipmap(3);
  gl.generateMipmap(3);
  assert.equal(totals.targetTextures, 80 + (5 + 2 + 1) * 4);
  gl.object = {};
  gl.renderbufferStorageMultisample(0, 4, 1, 10, 2);
  assert.equal(totals.renderbuffers, 320);
  assert.equal(totals.allocations - totals.deletes, 3);
});
