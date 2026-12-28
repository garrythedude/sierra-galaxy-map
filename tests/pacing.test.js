// The map core's pacing of decorative frames (decorFps, js/gl-core.js): on any screen they come evenly and never more
// often than asked for; and what a software WebGL2 goes without (quality()).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../js/gl-core.js'), 'utf8'), { window });
const { frameDue, quality } = window.MapCore;

// the gaps between the frames drawn in 10 s of a screen's refreshes, whose times jitter by up to ±0.2 ms
function gaps(hz, fps) {
  const out = [];
  let last = -Infinity;
  for (let i = 0; i < hz * 10; i++) {
    const now = i * 1000 / hz + 0.2 * Math.sin(i * 12.9898);
    if (!frameDue(now, last, fps)) continue;
    if (last > -Infinity) out.push(now - last);
    last = now;
  }
  return out;
}

test('decorative frames are even and no more often than asked for', () => {
  for (const [hz, every] of [[60, 2], [59.94, 2], [75, 3], [120, 4], [144, 5], [165, 6], [170, 6], [240, 8]]) {
    const g = gaps(hz, 30), want = every * 1000 / hz;
    assert.ok(want > 33.3, `${hz} Hz`);
    for (const d of g) assert.ok(Math.abs(d - want) < 0.5, `${hz} Hz: a gap of ${d} ms, not ${want}`);
  }
});

test('the first frame, and one after a pause, are due at once', () => {
  assert.equal(frameDue(5, -Infinity, 30), true);
  assert.equal(frameDue(5000, 1000, 30), true);
  assert.equal(frameDue(1016.7, 1000, 30), false);
});

test('a screen slower than the limit draws every refresh', () => {
  for (const d of gaps(24, 30)) assert.ok(Math.abs(d - 1000 / 24) < 0.5);
});

test('software WebGL2 gets no multisampling and at most 10 decorative frames a second of 30', () => {
  for (const name of [
    'ANGLE (Microsoft, Microsoft Basic Render Driver (0x0000008C) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'llvmpipe (LLVM 15.0.7, 256 bits)',
  ]) {
    for (const [decorFps, fps] of [[undefined, 10], [30, 10], [5, 5]]) {
      assert.deepEqual({ ...quality(name, { decorFps }) }, { antialias: false, decorFps: fps, maxFps: 30 }, name);
    }
  }
});

test('a video card gets what the options ask for', () => {
  for (const name of [
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 5060 Ti (0x00002D04) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (AMD, AMD Radeon(TM) Graphics (0x000013C0) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'Mesa Intel(R) UHD Graphics 620 (KBL GT2)', 'Apple M1', '',
  ]) {
    assert.deepEqual({ ...quality(name, {}) }, { antialias: true, decorFps: 0, maxFps: 0 }, name);
    assert.deepEqual({ ...quality(name, { antialias: false, decorFps: 30 }) }, { antialias: false, decorFps: 30, maxFps: 0 }, name);
  }
});
