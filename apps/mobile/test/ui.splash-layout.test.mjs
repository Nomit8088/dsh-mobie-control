import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("../src/ui/brand/SplashAnimation.tsx", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, jsxFactory: "element" },
}).outputText;

// Execute the real component and inspect the Image styles passed to RN. In RN,
// an Image without width/height can inherit its asset's 1024px intrinsic size.
function render(width, height, scheme) {
  const element = (type, props, ...children) => ({ type, props, children });
  const modules = {
    react: { useEffect() {}, useRef: (value) => ({ current: value }) },
    "react-native": {
      View: "View", Image: "Image", Text: "Text", StyleSheet: { create: (value) => value },
      useWindowDimensions: () => ({ width, height }),
      Animated: { View: "Animated.View", Value: class { interpolate() { return 1; } } },
    },
    "./SplashPerformance.tsx": { SplashPerformance: "SplashPerformance" },
  };
  const exports = {};
  new Function("require", "exports", "element", compiled)((name) => {
    if (name.endsWith(".png")) return { width: 1024, height: 1024 };
    assert.ok(name in modules, `known mocked dependency: ${name}`);
    return modules[name];
  }, exports, element);
  return exports.SplashAnimation({ still: true, scheme });
}
function images(node) {
  if (typeof node === "string") return [];
  return node.type === "Image" ? [node] : node.children.flatMap(images);
}

for (const [width, height] of [[320, 760], [411, 914], [844, 390], [1200, 2670]]) {
  for (const scheme of ["light", "dark"]) {
    test(`${scheme} ${width}x${height}: blink images share a compact explicit box`, () => {
      const tree = render(width, height, scheme);
      assert.equal(tree.props.style[1].backgroundColor, scheme === "dark" ? "#000000" : "#FFFFFF");
      const frames = images(tree);
      assert.equal(frames.length, 2);
      const size = Math.min(Math.min(width, height) * 0.28, 109, Math.max(0, height - 216));
      for (const frame of frames) {
        assert.deepEqual(frame.props.style, { position: "absolute", top: 0, left: 0, width: size, height: size });
        assert.equal(frame.props.resizeMode, "stretch");
      }
      assert.equal(tree.children[0].props.size, size);
      assert.equal(tree.children[0].props.scheme, scheme);
      assert.equal(tree.children[0].props.still, true);
      assert.equal(tree.children[1].children[0], "Cetus");
    });
  }
}
