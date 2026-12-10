// On macOS: node tools/brand-assets/build-bot-portraits.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { alphaBounds, createCanvas, decodePng, drawScaled, encodePng } from "./png.mjs";

const size = 256;
const assets = fileURLToPath(new URL("../../apps/mobile/assets/", import.meta.url));
const expressions = ["blink", "thinking", "happy"];
const accessories = ["scarf", "glasses", "bow", "topHat", "starClip", "cape"];

const path = (d, fill) => `<path d="${d}" fill="${fill}"/>`;
const stroke = (d, color, width) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const ellipse = (x, y, rx, ry, fill) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}"/>`;
const rect = (x, y, w, h, r, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`;
const transform = (value, drawing) => `<g transform="${value}">${drawing}</g>`;

const characters = {
  bun: {
    placement: [-23, -11, 1.18],
    eyes: [109, 166, 132],
    neck: [136, 185, 0.86],
    hat: [170, 51, 0.78, 15],
    clip: [69, 102, 0.72],
  },
  relay: {
    placement: [-43.5, -8, 1.34],
    neck: [128, 159, 0.81],
    hat: [177, 53, 0.68, 18],
    clip: [76, 81, 0.71],
  },
  penguin: {
    placement: [-57, -4, 1.45],
    eyes: [99, 166, 97],
    neck: [128, 136, 0.76],
    hat: [150, 40, 0.76, 12],
    clip: [79, 64, 0.72],
  },
};

// The approved raster portraits are the source of truth. Repaint only the
// affected parts of each face so animation keeps the original art in register.
function restoreColor(overlay, base, mask, sampleColor) {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const pixel = (y * size + x) * 4;
      const alpha = mask.data[pixel + 3];
      if (!alpha) continue;
      if (base.data[pixel + 3] < 250) throw new Error(`Expression extends outside the portrait at ${x},${y}`);
      overlay.data.set([...sampleColor(x, y), alpha], pixel);
    }
  }
}

function softenedPatch(base, rasterize, patches) {
  const overlay = createCanvas(size, size);
  for (const [shape, sample] of patches) {
    restoreColor(overlay, base, rasterize(shape), sample);
  }
  return overlay;
}

function blendRows(base, x, y, top, bottom) {
  const topPixel = (top * size + x) * 4;
  const bottomPixel = (bottom * size + x) * 4;
  const fraction = (y - top) / (bottom - top);
  return [0, 1, 2].map(channel => base.data[topPixel + channel] * (1 - fraction) + base.data[bottomPixel + channel] * fraction);
}

function bunExpression(state, base, rasterize) {
  const [offsetX, offsetY, scale] = characters.bun.placement;
  const skin = (_x, y) => {
    const sample = (y * size + Math.round(offsetX + 137 * scale)) * 4;
    return base.data.subarray(sample, sample + 3);
  };
  const patches = [
    [path("M88 117Q98 111 113 115Q123 117 122 138Q120 149 105 147Q94 147 93 136L84 129Z", "white"), skin],
    [path("M151 121Q155 112 174 115L190 119L190 129L180 135Q177 148 165 148Q150 148 151 121Z", "white"), skin],
  ];
  if (state === "happy") {
    patches.push([ellipse(138, 159, 14, 6, "white"),
      (x, y) => blendRows(base, x, y, Math.round(offsetY + 152 * scale), Math.round(offsetY + 167 * scale))]);
  }
  const overlay = softenedPatch(base, rasterize, patches);
  const ink = "#42302a";
  const eyes = {
    blink: stroke("M94 130Q108 141 120 131M154 131Q166 141 180 130", ink, 4),
    thinking: path("M93 124Q99 126 105 120Q115 115 123 123Q112 119 104 127ZM152 124Q160 116 171 118Q178 122 183 122Q178 129 169 123Q162 120 152 124Z", ink) +
      ellipse(113, 129, 9, 13, ink) + ellipse(172, 129, 9, 13, ink),
    happy: stroke("M94 136Q107 118 120 135M154 135Q167 118 180 136", ink, 4.5) +
      path("M127 156Q138 162 149 156Q145 168 138 167Q132 168 127 156Z", "#bf6859") +
      path("M133 164Q138 161 143 164Q138 168 133 164Z", "#eb9383"),
  }[state];
  drawScaled(overlay, rasterize(eyes), 0, 0, size, size);
  return overlay;
}

function penguinExpression(state, base, rasterize) {
  const [left, right, y] = characters.penguin.eyes;
  const [, offsetY, scale] = characters.penguin.placement;
  const eye = x => [ellipse(x, y, 8, 9, "white"),
    (column, row) => blendRows(base, column, row, Math.round(offsetY + 86 * scale), Math.round(offsetY + 108 * scale))];
  const overlay = softenedPatch(base, rasterize, [eye(left), eye(right)]);
  const ink = "#403330";
  const drawing = [left, right].map(x => {
    if (state === "blink") return stroke(`M${x - 5} 98q5 4 10 0`, ink, 3);
    if (state === "thinking") return ellipse(x + 3, 94, 5.2, 6, ink);
    return stroke(`M${x - 5} 100q5 -8 10 0`, ink, 3.5);
  }).join("");
  const smile = state === "happy" ? stroke("M124 110q10 6 20 -1", "#bc664a", 2.6) : "";
  drawScaled(overlay, rasterize(drawing + smile), 0, 0, size, size);
  return overlay;
}

function relayExpression(state, _base, rasterize) {
  const lens = ellipse(128, 118, 27, 27.5, "url(#lens)");
  if (state === "blink") {
    return rasterize(lens + path("M103 115Q128 106 153 115Q154 120 151 124Q128 117 105 124Q102 120 103 115Z", "#377d84") +
      stroke("M111 120Q128 117 145 120", "#9cdbdb", 3));
  }
  if (state === "thinking") {
    return rasterize(lens + ellipse(136, 111, 15, 16, "#4c9aa4") + ellipse(138, 108, 10.5, 11.5, "#78c9ce") +
      ellipse(141, 104, 5.7, 4.5, "#c8f1ed") + stroke("M111 129Q119 136 129 136", "#7fc8c9", 3));
  }
  return rasterize(lens + stroke("M111 123Q128 97 145 123", "#b8eddf", 6) +
    stroke("M115 132Q128 140 141 132", "#7fc8c9", 3));
}

function accessory(name, id) {
  const { eyes, hat, clip, neck } = characters[id];
  const [x, y, scale] = neck;
  const atNeck = drawing => transform(`translate(${x} ${y}) scale(${scale})`, drawing);
  const [hatX, hatY, hatScale, hatAngle] = hat;
  const [clipX, clipY, clipScale] = clip;
  switch (name) {
    case "scarf": return atNeck(
      path("M25 -4Q45 -4 47 10Q51 22 64 30Q50 35 36 26L23 11Z", "#965b79") +
      stroke("M-49 -4Q-17 18 23 7Q39 3 47 -5", "#8c536f", 21) +
      stroke("M-49 -6Q-17 13 23 5Q39 1 47 -7", "#bc819a", 15) +
      stroke("M-43 -7Q-17 7 18 2", "#d8a5af", 3) + ellipse(36, 5, 10, 10, "#a96985"));
    case "glasses": {
      const frame = "#333748";
      if (id === "relay") {
        return `<circle cx="128" cy="118" r="34" fill="none" stroke="${frame}" stroke-width="5"/>` +
          stroke("M160 109Q174 100 185 100", frame, 5) + stroke("M112 89Q119 85 128 85", "#8899a8", 2);
      }
      const [left, right, eyeY] = eyes;
      const width = id === "bun" ? 42 : 36;
      const lens = eyeX => `<rect x="${eyeX - width / 2}" y="${eyeY - 16}" width="${width}" height="32" rx="10" fill="none" stroke="${frame}" stroke-width="4.5"/>`;
      return lens(left) + lens(right) + stroke(`M${left + width / 2} ${eyeY - 4}Q${(left + right) / 2} ${eyeY - 13} ${right - width / 2} ${eyeY - 4}`, frame, 4.5);
    }
    case "bow": return atNeck(
      path("M0 8C-12 0 -28 -5 -32 -1Q-37 10 -31 23C-23 25 -9 19 0 15C9 19 23 25 31 23Q37 10 32 -1C28 -5 12 0 0 8Z", "#34364b") +
      stroke("M-25 3Q-13 5 -7 9M25 3Q13 5 7 9", "#73788d", 3) + rect(-7, 5, 14, 15, 5, "#efe4d2"));
    case "topHat": return transform(`translate(${hatX} ${hatY}) rotate(${hatAngle}) scale(${hatScale})`,
      path("M-29 -35Q0 -41 29 -35L25 1H-25Z", "#333749") + path("M-23 -33L-12 -35L-11 -10H-21Z", "#535669") +
      path("M-26 -10Q0 -7 26 -11L25 2L-25 3Z", "#ab6d87") + ellipse(0, 4, 41, 7, "#2f3144"));
    case "starClip": return transform(`translate(${clipX} ${clipY}) rotate(-16) scale(${clipScale})`,
      rect(-23, -4, 44, 8, 4, "#a3755a") + path("M0 -21L7 -8L22 -6L12 4L14 20L0 13L-14 20L-12 4L-22 -6L-7 -8Z", "#c48c59") +
      path("M0 -17L6 -6L18 -4L9 4L11 16L0 10L-11 16L-9 4L-18 -4L-6 -6Z", "#ffda92"));
    case "cape": return atNeck(
      path("M-47 -5Q-23 5 0 6Q23 5 47 -5Q65 5 68 31Q36 43 0 25Q-36 43 -68 31Q-65 5 -47 -5Z", "#4e637f") +
      path("M-46 0Q-26 10 -4 12Q-30 29 -61 28Q-59 12 -46 0ZM46 0Q26 10 4 12Q30 29 61 28Q59 12 46 0Z", "#7891ac") +
      ellipse(0, 10, 9, 7, "#e9b774") + ellipse(0, 9, 4, 3, "#fff0c1"));
    default: throw new Error(`Unknown accessory ${name}`);
  }
}

const drawExpression = { bun: bunExpression, relay: relayExpression, penguin: penguinExpression };
const temporary = mkdtempSync(join(tmpdir(), "cetus-portraits-"));
try {
  const svgPath = join(temporary, "sprite.svg");
  const pngPath = join(temporary, "sprite.png");
  function rasterize(drawing, [x, y, scale]) {
    const art = transform(`translate(${x} ${y}) scale(${scale})`, drawing);
    writeFileSync(svgPath, `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
      <defs><linearGradient id="lens" x2="0" y2="1"><stop stop-color="#78c3c8"/><stop offset="1" stop-color="#4a9ca3"/></linearGradient></defs>
      ${art}
    </svg>`);
    execFileSync("sips", ["-s", "format", "png", svgPath, "--out", pngPath]);
    return decodePng(readFileSync(pngPath));
  }
  function saveLayer(directory, id, state, image) {
    const bounds = alphaBounds(image, 0);
    if (image.width !== size || image.height !== size || !bounds || bounds.minX <= 0 || bounds.minY <= 0 ||
      bounds.maxX >= size - 1 || bounds.maxY >= size - 1) {
      throw new Error(`Invalid layer bounds for ${id}/${state}`);
    }
    writeFileSync(join(assets, directory, `${id}-${state}.png`), encodePng(image));
  }

  for (const id of Object.keys(characters)) {
    const base = decodePng(readFileSync(join(assets, "bot-avatars", `${id}.png`)));
    if (base.width !== size || base.height !== size) throw new Error(`Invalid canvas for ${id}`);
    const drawLayer = drawing => rasterize(drawing, characters[id].placement);
    for (const state of expressions) {
      saveLayer("bot-avatar-expressions", id, state, drawExpression[id](state, base, drawLayer));
    }
    for (const state of accessories) {
      saveLayer("bot-avatar-accessories", id, state, drawLayer(accessory(state, id)));
    }
  }
} finally {
  rmSync(temporary, { recursive: true });
}
