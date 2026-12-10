import assert from "node:assert/strict";
import test from "node:test";
import { createCanvas, drawScaled } from "./png.mjs";

test("a translucent PNG pixel keeps the destination color in a source-over blend", () => {
  const source = createCanvas(1, 1);
  source.data.set([30, 80, 160, 128]);
  const canvas = createCanvas(1, 1);
  canvas.data.set([230, 220, 200, 255]);

  drawScaled(canvas, source, 0, 0, 1, 1);

  assert.deepEqual([...canvas.data], [130, 150, 180, 255]);
});
