/**
 * Static image imports.
 *
 * Metro turns `import logo from "./x.png"` into an asset module whose default
 * export is an opaque image source, so the app can pass it straight to
 * `<Image source={...} />`. Expo ships declarations for web-oriented assets
 * (css/sass) but not for bitmap images, so the app declares them once here
 * instead of each component casting.
 */

declare module "*.png" {
  const source: number;
  export default source;
}

declare module "*.jpg" {
  const source: number;
  export default source;
}

declare module "*.jpeg" {
  const source: number;
  export default source;
}

declare module "*.webp" {
  const source: number;
  export default source;
}
