import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PLATFORM_AVATAR_DATA_URI_MAX_CHARS, isPlatformAvatarDataUri, parsePlatformAccountAvatarRequest,
  parsePlatformAvatarRequest, parsePlatformAvatarView,
} from "../lib/index.js";

const accountId = "acc_AAAAAAAAAAAAAAAAAAAAAA";
const uri = (type, bytes) => `data:image/${type};base64,${Buffer.from(bytes).toString("base64")}`;
const jpeg = uri("jpeg", [0xff, 0xd8, 0xff, 0xe0, ...new Array(16).fill(1)]);
const png = uri("png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(8).fill(0)]);

test("avatar data URIs must match their declared image type and size budget", () => {
  assert.equal(isPlatformAvatarDataUri(jpeg), true);
  assert.equal(isPlatformAvatarDataUri(png), true);
  assert.equal(isPlatformAvatarDataUri(uri("png", [0xff, 0xd8, 0xff, 0xe0, ...new Array(16).fill(1)])), false);
  assert.equal(isPlatformAvatarDataUri(uri("gif", [0x47, 0x49, 0x46, 0x38, ...new Array(16).fill(1)])), false);
  assert.equal(isPlatformAvatarDataUri(`${jpeg}A`.padEnd(PLATFORM_AVATAR_DATA_URI_MAX_CHARS + 4, "A")), false);
});

test("avatar requests and views are exact", () => {
  assert.deepEqual(parsePlatformAvatarRequest({ avatar: { kind: "preset", preset: "moon:violet" } }),
    { avatar: { kind: "preset", preset: "moon:violet" } });
  assert.deepEqual(parsePlatformAvatarRequest({ avatar: null }), { avatar: null });
  assert.equal(parsePlatformAvatarRequest({ avatar: { kind: "preset", preset: "moon:green" } }), null);
  assert.equal(parsePlatformAvatarRequest({ avatar: { kind: "image", dataUri: jpeg, extra: 1 } }), null);
  assert.equal(parsePlatformAccountAvatarRequest({ accountId })?.accountId, accountId);
  assert.equal(parsePlatformAccountAvatarRequest({ accountId: "someone" }), null);
  const view = { schemaVersion: 1, accountId, avatar: { kind: "image", dataUri: jpeg }, updatedAt: 5 };
  assert.deepEqual(parsePlatformAvatarView(view), view);
  assert.deepEqual(parsePlatformAvatarView({ ...view, avatar: null, updatedAt: null })?.avatar, null);
  assert.equal(parsePlatformAvatarView({ ...view, updatedAt: null }), null);
});
