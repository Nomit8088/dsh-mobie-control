import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Rasterize only uqr's black module rectangles, without a browser, network requests or a stored QR image.
export async function readInvite(svg) {
  const side = Number(/viewBox="0 0 (\d+) \1"/.exec(svg)?.[1]);
  assert.ok(side > 0 && side <= 1024);
  const path = /<path fill="black" d="([^"]+)"\/>/.exec(svg)?.[1];
  assert.ok(path);
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  const pixel = new Uint32Array(data.buffer);
  const black = new Uint32Array(Uint8Array.of(0, 0, 0, 255).buffer)[0];
  const rest = path.replace(/M(\d+),(\d+)h(\d+)v\3h-\3z/g, (_, left, top, size) => {
    const x = Number(left), y = Number(top), width = Number(size);
    assert.ok(width > 0 && x + width <= side && y + width <= side);
    for (let row = y; row < y + width; row++) pixel.fill(black, row * side + x, row * side + x + width);
    return '';
  });
  assert.ok(!rest);
  return decodePixels(data, side);
}

// The CLI draws white half-blocks on black, two module rows per terminal line.
export function readTerminalInvite(code) {
  const lines = /^\x1b\[97;40m([ █▀▄\n]+)\x1b\[0m$/.exec(code)?.[1].split('\n');
  const width = lines?.[0].length;
  assert.ok(width > 8 && width <= 185 && lines.length === Math.ceil(width / 2));
  assert.ok(lines.every(line => line.length === width));
  const size = 4, side = width * size;
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  const pixel = new Uint32Array(data.buffer);
  const black = new Uint32Array(Uint8Array.of(0, 0, 0, 255).buffer)[0];
  for (let y = 0; y < width; y++) {
    const line = lines[Math.floor(y / 2)];
    for (let x = 0; x < width; x++) {
      if (line[x] !== ' ' && line[x] !== (y % 2 ? '▀' : '▄')) continue;
      for (let dy = 0; dy < size; dy++) {
        const start = (y * size + dy) * side + x * size;
        pixel.fill(black, start, start + size);
      }
    }
  }
  return decodePixels(data, side);
}

async function decodePixels(data, side) {
  const app = createRequire(new URL('../../../apps/mobile/package.json', import.meta.url));
  const camera = createRequire(app.resolve('expo-camera/package.json'));
  const barcode = createRequire(camera.resolve('barcode-detector'));
  const { prepareZXingModule, readBarcodes } = barcode('zxing-wasm/reader');
  const local = barcode.resolve('zxing-wasm/reader/zxing_reader.wasm');
  await prepareZXingModule({ overrides: { wasmBinary: readFileSync(local), locateFile: () => local }, fireImmediately: true });
  const codes = await readBarcodes({ data, width: side, height: side }, { formats: ['QRCode'] });
  assert.equal(codes.length, 1);
  return codes[0].text;
}
