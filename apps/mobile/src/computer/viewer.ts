/**
 * Offline self-contained Canvas desktop viewer HTML builder for `BotComputerLocalProxy`.
 *
 * Security invariants:
 *  - ZERO external scripts, stylesheets, fonts, images, or network URLs.
 *  - ZERO `ticket`, `tlsSpkiSha256B64`, or upstream Tailnet address embedded in HTML/JS;
 *    WebView connects strictly to `ws://127.0.0.1:<location.port>/stream` and native Kotlin
 *    completes the upstream `{ t: "auth", sessionId, ticket }` handshake.
 *  - Watch-only mode (`controlMode !== "human_takeover"`) permits local pinch-zoom/pan ONLY
 *    and NEVER emits `mouse` or `key` frames.
 *  - Takeover mode (`controlMode === "human_takeover"`) supports:
 *      * Trackpad mode (default): 1-finger relative cursor movement + tap left-click +
 *        double-tap double-click + long-press drag + 2-finger tap right-click + 2-finger scroll
 *      * Direct tap mode: direct coordinate click / double-click / drag + 2-finger right-click/scroll
 *      * Pinch-to-zoom & pan in both modes
 *      * RN-dispatched quick keys & whole-sentence Chinese/English text via `window.__cetusComputerReceive`
 */
import type { BotComputerStateMode } from "@dsh-mobile/protocol";
import {
  BOT_COMPUTER_LOCAL_STREAM_PATH,
  BOT_COMPUTER_VIDEO_FRAME_TYPE,
  BOT_COMPUTER_VIDEO_HEADER_BYTES,
  type BotComputerInputMode,
} from "./policy.ts";

export interface BotComputerViewerOptions {
  readonly width: number;
  readonly height: number;
  readonly initialControlMode: BotComputerStateMode;
  readonly initialInputLocked?: boolean;
  readonly initialInputMode?: BotComputerInputMode;
}

export function buildBotComputerViewerHtml(options: BotComputerViewerOptions): string {
  const safeW = Number.isFinite(options.width) && options.width > 0 ? Math.min(16_384, Math.round(options.width)) : 1280;
  const safeH = Number.isFinite(options.height) && options.height > 0 ? Math.min(16_384, Math.round(options.height)) : 800;
  const initMode = JSON.stringify(options.initialControlMode);
  const initInput = JSON.stringify(options.initialInputMode ?? "trackpad");
  const streamPath = JSON.stringify(BOT_COMPUTER_LOCAL_STREAM_PATH);

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<title>Mac 副屏查看器</title>
<style>
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}
html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000;touch-action:none;font-family:-apple-system,BlinkMacSystemFont,sans-serif}
#stage{position:relative;width:100%;height:100%;overflow:hidden;display:flex;align-items:center;justify-content:center;background:#000;touch-action:none}
#viewport{position:relative;transform-origin:center center;will-change:transform;flex:none}
#screen{display:block;background:#09090b;box-shadow:0 0 0 1px rgba(255,255,255,0.08)}
#cursor{position:absolute;left:0;top:0;width:18px;height:18px;margin-left:-9px;margin-top:-9px;border-radius:50%;border:2px solid #fbbf24;background:rgba(251,191,36,0.22);box-shadow:0 0 0 1px rgba(0,0,0,0.8);pointer-events:none;display:none;z-index:10;will-change:transform}
#cursor::after{content:"";position:absolute;left:50%;top:50%;width:4px;height:4px;margin-left:-2px;margin-top:-2px;border-radius:50%;background:#fff}
#hint{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);color:#a1a1aa;font-size:13px;letter-spacing:0.2px;pointer-events:none;text-align:center;padding:8px 14px;border-radius:10px;background:rgba(16,16,19,0.78);border:1px solid rgba(255,255,255,0.08)}
#hint.hidden{display:none}
</style>
</head>
<body>
<div id="stage">
  <div id="viewport">
    <canvas id="screen" role="img" aria-label="Mac 副屏，仅查看" width="${safeW}" height="${safeH}"></canvas>
    <div id="cursor" aria-hidden="true"></div>
  </div>
</div>
<div id="hint" role="status">正在等待 Mac 副屏首帧…</div>
<script>
(function(){
  var FRAME_TYPE = ${BOT_COMPUTER_VIDEO_FRAME_TYPE};
  var HEADER_BYTES = ${BOT_COMPUTER_VIDEO_HEADER_BYTES};
  var STREAM_PATH = ${streamPath};

  var stage = document.getElementById("stage");
  var viewport = document.getElementById("viewport");
  var canvas = document.getElementById("screen");
  var ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
  var cursorEl = document.getElementById("cursor");
  var hintEl = document.getElementById("hint");

  var displayW = ${safeW};
  var displayH = ${safeH};
  var controlMode = ${initMode};
  var inputLocked = ${options.initialInputLocked === true};
  var inputMode = ${initInput};
  var zoom = 1;
  var panX = 0;
  var panY = 0;
  var cursorX = Math.round(displayW / 2);
  var cursorY = Math.round(displayH / 2);

  var browserReady = false;
  var source = "desktop";
  var requestedSource = null;
  var sourceTimer = null;
  var awaitingPage = false;
  var frameGeneration = 0;
  var ws = null;
  var pingTimer = null;
  var decoding = false;
  var pendingFrame = null;
  var hasRenderedFirstFrame = false;
  var lastFrameSeq = 0;
  var framesInWindow = 0;
  var statsWindowStart = Date.now();

  function postToRn(payload) {
    try {
      if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === "function") {
        window.ReactNativeWebView.postMessage(JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function sendWs(payload) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      if (payload.t === "mouse" || payload.t === "key") {
        if (!isTakeover() || requestedSource || awaitingPage || !hasRenderedFirstFrame) return false;
        if (source === "browser") payload.source = "browser";
      }
      ws.send(JSON.stringify(payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  function isTakeover() {
    return !inputLocked && controlMode === "human_takeover";
  }

  function clampCoord(x, y) {
    return {
      x: Math.max(0, Math.min(displayW - 1, Math.round(x))),
      y: Math.max(0, Math.min(displayH - 1, Math.round(y))),
    };
  }

  function fitCanvas() {
    var sw = stage.clientWidth || window.innerWidth || 1;
    var sh = stage.clientHeight || window.innerHeight || 1;
    var scale = Math.min(sw / displayW, sh / displayH);
    var cssW = Math.max(1, Math.floor(displayW * scale));
    var cssH = Math.max(1, Math.floor(displayH * scale));
    canvas.style.width = cssW + "px";
    canvas.style.height = cssH + "px";
    applyTransform();
  }

  function clampPan() {
    if (zoom <= 1.001) {
      zoom = 1;
      panX = 0;
      panY = 0;
      return;
    }
    var sw = stage.clientWidth || window.innerWidth || 1;
    var sh = stage.clientHeight || window.innerHeight || 1;
    var cw = parseFloat(canvas.style.width) || sw;
    var ch = parseFloat(canvas.style.height) || sh;
    var maxX = Math.max(0, (cw * zoom - sw) / 2 + 24);
    var maxY = Math.max(0, (ch * zoom - sh) / 2 + 24);
    panX = Math.max(-maxX, Math.min(maxX, panX));
    panY = Math.max(-maxY, Math.min(maxY, panY));
  }

  function applyTransform() {
    clampPan();
    viewport.style.transform = "translate3d(" + panX.toFixed(1) + "px," + panY.toFixed(1) + "px,0) scale(" + zoom.toFixed(3) + ")";
    updateCursorOverlay();
  }

  function updateCursorOverlay() {
    var enabled = isTakeover() && hasRenderedFirstFrame && !requestedSource && !awaitingPage;
    canvas.ariaLabel = (source === "browser" ? "专属 Chrome" : "Mac 副屏") +
      (!enabled ? "，仅查看" : inputMode === "direct" ? "，直点模式" : "，触控板模式");
    if (!enabled) {
      cursorEl.style.display = "none";
      return;
    }
    var cw = parseFloat(canvas.style.width) || displayW;
    var ch = parseFloat(canvas.style.height) || displayH;
    var px = (cursorX / displayW) * cw;
    var py = (cursorY / displayH) * ch;
    cursorEl.style.display = "block";
    cursorEl.style.transform = "translate3d(" + px.toFixed(1) + "px," + py.toFixed(1) + "px,0) scale(" + (1 / zoom) + ")";
  }

  function screenToDisplay(clientX, clientY, dragging) {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var rx = (clientX - rect.left) / rect.width;
    var ry = (clientY - rect.top) / rect.height;
    if (!dragging && (rx < 0 || ry < 0 || rx >= 1 || ry >= 1)) return null;
    return clampCoord(rx * displayW, ry * displayH);
  }

  function renderNextFrame() {
    if (decoding || !pendingFrame) return;
    var next = pendingFrame;
    pendingFrame = null;
    decoding = true;

    function paint(image) {
      if (!ctx || next.generation !== frameGeneration) return;
      if (canvas.width !== next.width || canvas.height !== next.height || displayW !== next.width || displayH !== next.height) {
        canvas.width = next.width;
        canvas.height = next.height;
        displayW = next.width;
        displayH = next.height;
        cursorX = Math.floor(displayW / 2);
        cursorY = Math.floor(displayH / 2);
        cancelGesture();
        fitCanvas();
      }
      // A decoded packet is not proof that this surface received a frame.
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      if (!hasRenderedFirstFrame) {
        hasRenderedFirstFrame = true;
        updateCursorOverlay();
        postToRn({ t: "viewer/painted", source: source });
        hintEl.classList.add("hidden");
      }
      lastFrameSeq = next.seq;
      framesInWindow += 1;
      var now = Date.now();
      if (now - statsWindowStart >= 1500) {
        var elapsedSec = Math.max(0.001, (now - statsWindowStart) / 1000);
        postToRn({
          t: "viewer/stats",
          fps: framesInWindow / elapsedSec,
          frameSeq: lastFrameSeq,
          width: displayW,
          height: displayH,
          zoom: zoom,
        });
        framesInWindow = 0;
        statsWindowStart = now;
      }
    }

    function done() {
      decoding = false;
      if (pendingFrame) renderNextFrame();
    }

    if (typeof createImageBitmap === "function") {
      createImageBitmap(next.blob).then(function(bitmap) {
        try { paint(bitmap); }
        finally { if (typeof bitmap.close === "function") bitmap.close(); }
      }).then(done, done);
    } else {
      var url = URL.createObjectURL(next.blob);
      var img = new Image();
      img.onload = function() {
        try { paint(img); }
        finally { URL.revokeObjectURL(url); done(); }
      };
      img.onerror = function() {
        URL.revokeObjectURL(url);
        done();
      };
      img.src = url;
    }
  }

  function handleBinaryPacket(buffer) {
    if (!buffer || buffer.byteLength <= HEADER_BYTES) return;
    var view = new DataView(buffer);
    if (view.getUint8(0) !== FRAME_TYPE) return;
    var seq = view.getUint32(1, false);
    var width = view.getUint16(13, false);
    var height = view.getUint16(15, false);
    if (width <= 0 || height <= 0) return;
    var jpegBytes = new Uint8Array(buffer, HEADER_BYTES);
    pendingFrame = {
      generation: frameGeneration,
      seq: seq,
      width: width,
      height: height,
      blob: new Blob([jpegBytes], { type: "image/jpeg" }),
    };
    renderNextFrame();
  }

  // ----- Touch gesture handling (strictly gated by controlMode) -----
  var lastMoveSentAt = 0;
  var lastScrollSentAt = 0;
  var lastTapAt = 0;
  var lastTapCoord = null;
  var longPressTimer = null;

  var gesture = {
    mode: "none", // "none" | "one" | "two"
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startAt: 0,
    moved: false,
    dragging: false,
    dragOriginX: 0,
    dragOriginY: 0,
    startPanX: 0,
    startPanY: 0,
    twoStartDist: 0,
    twoLastDist: 0,
    twoStartZoom: 1,
    twoLastMidX: 0,
    twoLastMidY: 0,
    twoStartMidX: 0,
    twoStartMidY: 0,
    twoStartAt: 0,
    twoMoved: false,
    twoIntent: "undecided", // "undecided" | "pinch" | "scroll"
  };

  function clearLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function cancelGesture() {
    clearLongPress();
    gesture.mode = "none";
    gesture.dragging = false;
    lastTapCoord = null;
    lastTapAt = 0;
  }

  function touchDist(t0, t1) {
    var dx = t1.clientX - t0.clientX;
    var dy = t1.clientY - t0.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function sendMouse(payload) {
    if (!isTakeover()) return;
    sendWs(payload);
  }

  stage.addEventListener("touchstart", function(ev) {
    ev.preventDefault();
    clearLongPress();
    if (requestedSource || awaitingPage || !hasRenderedFirstFrame) return;
    var touches = ev.touches;
    if (touches.length === 1) {
      var t = touches[0];
      gesture.mode = "one";
      gesture.startX = t.clientX;
      gesture.startY = t.clientY;
      gesture.lastX = t.clientX;
      gesture.lastY = t.clientY;
      gesture.startAt = Date.now();
      gesture.moved = false;
      gesture.dragging = false;
      gesture.startPanX = panX;
      gesture.startPanY = panY;

      if (isTakeover() && inputMode === "direct") {
        var pt = screenToDisplay(t.clientX, t.clientY);
        if (!pt) { cancelGesture(); return; }
        cursorX = pt.x;
        cursorY = pt.y;
        gesture.dragOriginX = pt.x;
        gesture.dragOriginY = pt.y;
        updateCursorOverlay();
      } else if (isTakeover() && inputMode === "trackpad") {
        gesture.dragOriginX = cursorX;
        gesture.dragOriginY = cursorY;
        longPressTimer = setTimeout(function() {
          if (gesture.mode === "one" && !gesture.moved && isTakeover()) {
            gesture.dragging = true;
            gesture.dragOriginX = cursorX;
            gesture.dragOriginY = cursorY;
          }
        }, 380);
      }
    } else if (touches.length >= 2) {
      var t0 = touches[0];
      var t1 = touches[1];
      gesture.mode = "two";
      gesture.twoStartDist = Math.max(10, touchDist(t0, t1));
      gesture.twoLastDist = gesture.twoStartDist;
      gesture.twoStartZoom = zoom;
      gesture.startPanX = panX;
      gesture.startPanY = panY;
      gesture.twoStartMidX = (t0.clientX + t1.clientX) / 2;
      gesture.twoStartMidY = (t0.clientY + t1.clientY) / 2;
      gesture.twoLastMidX = gesture.twoStartMidX;
      gesture.twoLastMidY = gesture.twoStartMidY;
      gesture.twoStartAt = Date.now();
      gesture.twoMoved = false;
      gesture.twoIntent = "undecided";
    }
  }, { passive: false });

  stage.addEventListener("touchmove", function(ev) {
    ev.preventDefault();
    var touches = ev.touches;
    var now = Date.now();

    if (gesture.mode === "one" && touches.length === 1) {
      var t = touches[0];
      var dx = t.clientX - gesture.lastX;
      var dy = t.clientY - gesture.lastY;
      var totalTravel = Math.hypot(t.clientX - gesture.startX, t.clientY - gesture.startY);
      if (totalTravel > 8) {
        gesture.moved = true;
        clearLongPress();
      }
      gesture.lastX = t.clientX;
      gesture.lastY = t.clientY;

      if (!isTakeover()) {
        // Watch-only: strictly local pan when zoomed, zero remote input.
        if (zoom > 1.01) {
          panX = gesture.startPanX + (t.clientX - gesture.startX);
          panY = gesture.startPanY + (t.clientY - gesture.startY);
          applyTransform();
        }
        return;
      }

      if (inputMode === "trackpad") {
        var cw = parseFloat(canvas.style.width) || 400;
        var sensitivity = (displayW / Math.max(180, cw)) * (1.35 / Math.max(1, zoom * 0.85));
        var next = clampCoord(cursorX + dx * sensitivity, cursorY + dy * sensitivity);
        cursorX = next.x;
        cursorY = next.y;
        updateCursorOverlay();
        if (!gesture.dragging && now - lastMoveSentAt >= 36) {
          lastMoveSentAt = now;
          sendMouse({ t: "mouse", action: "move", x: cursorX, y: cursorY });
        }
      } else {
        var pt = screenToDisplay(t.clientX, t.clientY, true);
        if (!pt) { cancelGesture(); return; }
        cursorX = pt.x;
        cursorY = pt.y;
        updateCursorOverlay();
        if (totalTravel > 12) gesture.dragging = true;
      }
      return;
    }

    if (gesture.mode === "two" && touches.length >= 2) {
      var t0 = touches[0];
      var t1 = touches[1];
      var dist = Math.max(10, touchDist(t0, t1));
      var midX = (t0.clientX + t1.clientX) / 2;
      var midY = (t0.clientY + t1.clientY) / 2;
      var distRatio = dist / gesture.twoStartDist;
      var midTravel = Math.hypot(midX - gesture.twoStartMidX, midY - gesture.twoStartMidY);
      if (midTravel > 10 || Math.abs(distRatio - 1) > 0.08) {
        gesture.twoMoved = true;
      }

      if (gesture.twoIntent === "undecided") {
        if (Math.abs(distRatio - 1) > 0.12) {
          gesture.twoIntent = "pinch";
        } else if (isTakeover() && midTravel > 14 && Math.abs(distRatio - 1) <= 0.1) {
          gesture.twoIntent = "scroll";
        } else if (!isTakeover() && midTravel > 10) {
          gesture.twoIntent = "pinch";
        }
      }

      if (gesture.twoIntent === "pinch" || !isTakeover()) {
        zoom = Math.max(1, Math.min(4, gesture.twoStartZoom * distRatio));
        var cx = stage.clientWidth / 2, cy = stage.clientHeight / 2;
        var factor = zoom / gesture.twoStartZoom;
        panX = midX - cx - (gesture.twoStartMidX - cx - gesture.startPanX) * factor;
        panY = midY - cy - (gesture.twoStartMidY - cy - gesture.startPanY) * factor;
        applyTransform();
      } else if (gesture.twoIntent === "scroll" && isTakeover()) {
        var sdx = midX - gesture.twoLastMidX;
        var sdy = midY - gesture.twoLastMidY;
        if (now - lastScrollSentAt >= 45 && (Math.abs(sdx) >= 1 || Math.abs(sdy) >= 1)) {
          lastScrollSentAt = now;
          sendMouse({
            t: "mouse",
            action: "scroll",
            x: cursorX,
            y: cursorY,
            deltaX: Math.round(sdx * 1.2),
            deltaY: Math.round(sdy * 1.4),
          });
        }
      }

      gesture.twoLastDist = dist;
      gesture.twoLastMidX = midX;
      gesture.twoLastMidY = midY;
    }
  }, { passive: false });

  stage.addEventListener("touchend", function(ev) {
    ev.preventDefault();
    clearLongPress();
    var now = Date.now();

    if (gesture.mode === "two" && ev.touches.length === 0) {
      if (zoom !== gesture.twoStartZoom) postToRn({ t: "viewer/zoom", zoom: zoom });
      var twoElapsed = now - gesture.twoStartAt;
      if (!gesture.twoMoved && twoElapsed < 280 && isTakeover()) {
        if (inputMode === "direct") {
          var rightPt = screenToDisplay(gesture.twoStartMidX, gesture.twoStartMidY);
          if (!rightPt) { cancelGesture(); return; }
          cursorX = rightPt.x;
          cursorY = rightPt.y;
          updateCursorOverlay();
        }
        sendMouse({ t: "mouse", action: "right_click", x: cursorX, y: cursorY, button: "right" });
      }
      gesture.mode = "none";
      return;
    }

    if (gesture.mode === "one" && ev.touches.length === 0) {
      var elapsed = now - gesture.startAt;
      if (!isTakeover()) {
        // Watch-only: double-tap toggles 1x <-> 2x zoom locally.
        if (!gesture.moved && elapsed < 260) {
          if (now - lastTapAt < 320) {
            zoom = zoom > 1.2 ? 1 : 2;
            panX = 0;
            panY = 0;
            applyTransform();
            postToRn({ t: "viewer/zoom", zoom: zoom });
            lastTapAt = 0;
          } else {
            lastTapAt = now;
          }
        }
        gesture.mode = "none";
        return;
      }

      if (gesture.dragging && gesture.moved) {
        sendMouse({
          t: "mouse",
          action: "drag",
          x: gesture.dragOriginX,
          y: gesture.dragOriginY,
          toX: cursorX,
          toY: cursorY,
          button: "left",
        });
      } else if (!gesture.moved && elapsed < 280) {
        var isDouble = lastTapCoord && (now - lastTapAt < 320) &&
          Math.hypot(cursorX - lastTapCoord.x, cursorY - lastTapCoord.y) < 32;
        if (isDouble) {
          sendMouse({ t: "mouse", action: "double_click", x: cursorX, y: cursorY, button: "left" });
          lastTapAt = 0;
          lastTapCoord = null;
        } else {
          sendMouse({ t: "mouse", action: "click", x: cursorX, y: cursorY, button: "left" });
          lastTapAt = now;
          lastTapCoord = { x: cursorX, y: cursorY };
        }
      }
      gesture.mode = "none";
      gesture.dragging = false;
    }
  }, { passive: false });

  stage.addEventListener("touchcancel", cancelGesture);

  // Drop queued frames and asynchronous decodes from the prior surface, even at equal resolutions.
  function resetSurface() {
    frameGeneration++;
    pendingFrame = null;
    hasRenderedFirstFrame = false;
    postToRn({ t: "viewer/blank" });
    if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    hintEl.textContent = source === "browser" ? "正在等待 Chrome 页面…" : "正在等待 Mac 副屏首帧…";
    hintEl.classList.remove("hidden");
    cancelGesture();
    cursorX = Math.floor(displayW / 2);
    cursorY = Math.floor(displayH / 2);
    zoom = 1;
    panX = panY = 0;
    fitCanvas();
  }

  // ----- RN -> WebView command receiver -----
  window.__cetusComputerReceive = function(cmd) {
    if (!cmd || typeof cmd !== "object") return;
    if (cmd.t === "source") {
      if (!browserReady || requestedSource || cmd.source === source ||
          (cmd.source !== "desktop" && cmd.source !== "browser")) return;
      requestedSource = cmd.source;
      cancelGesture();
      updateCursorOverlay();
      sendWs({ t: "source", source: requestedSource });
      // No acknowledgement means the input destination is ambiguous. Force a fresh session.
      sourceTimer = setTimeout(function() { ws.close(4010, "source timeout"); }, 30000);
    } else if (cmd.t === "browser") {
      if (!browserReady || requestedSource || source !== "browser" || !cmd.input) return;
      if (cmd.input.action !== "status" && !isTakeover()) {
        postToRn({ t: "viewer/browserError", error: "请先接管浏览器" });
        return;
      }
      if (cmd.input.action !== "status" && cmd.input.action !== "settings") {
        awaitingPage = true;
        cancelGesture();
        updateCursorOverlay();
      }
      sendWs({ t: "browser", input: cmd.input });
    } else if (cmd.t === "setInputLocked" && typeof cmd.locked === "boolean") {
      if (inputLocked !== cmd.locked) cancelGesture();
      inputLocked = cmd.locked;
      updateCursorOverlay();
    } else if (cmd.t === "setControlMode" && typeof cmd.mode === "string") {
      var wasTakeover = isTakeover();
      if (controlMode !== cmd.mode) cancelGesture();
      controlMode = cmd.mode;
      updateCursorOverlay();
      if (isTakeover() !== wasTakeover) {
        sendWs({ t: "mode", fps: isTakeover() ? 10 : 4 });
      }
    } else if (cmd.t === "setInputMode" && (cmd.inputMode === "trackpad" || cmd.inputMode === "direct")) {
      if (inputMode !== cmd.inputMode) cancelGesture();
      inputMode = cmd.inputMode;
      updateCursorOverlay();
    } else if (cmd.t === "resetView") {
      cancelGesture();
      zoom = 1;
      panX = 0;
      panY = 0;
      applyTransform();
      postToRn({ t: "viewer/zoom", zoom: 1 });
    } else if (cmd.t === "setFps" && typeof cmd.fps === "number") {
      sendWs({ t: "mode", fps: Math.max(1, Math.min(30, Math.round(cmd.fps))) });
    } else if (cmd.t === "sendKey" && isTakeover()) {
      if (cmd.action === "type" && typeof cmd.text === "string" && cmd.text.length > 0) {
        sendWs({ t: "key", action: "type", text: cmd.text, mode: cmd.mode || "auto" });
      } else if (cmd.action === "key_press" && typeof cmd.key === "string") {
        sendWs({ t: "key", action: "key_press", key: cmd.key });
      } else if (cmd.action === "hotkey" && typeof cmd.key === "string" && Array.isArray(cmd.modifiers)) {
        sendWs({ t: "key", action: "hotkey", key: cmd.key, modifiers: cmd.modifiers });
      }
    }
  };

  function connect() {
    postToRn({ t: "viewer/connecting" });
    var url = "ws://127.0.0.1:" + location.port + STREAM_PATH;
    ws = new WebSocket(url);
    ws.binaryType = "arraybuffer";

    ws.onopen = function() {
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(function() {
        sendWs({ t: "ping", ts: Date.now() });
      }, 15000);
    };

    ws.onmessage = function(ev) {
      if (ev.data instanceof ArrayBuffer) {
        handleBinaryPacket(ev.data);
        return;
      }
      if (typeof ev.data !== "string") return;
      var msg;
      try { msg = JSON.parse(ev.data); } catch (_) { return; }
      if (!msg || typeof msg !== "object") return;
      if (msg.t === "ready") {
        browserReady = msg.browserReady === true;
        if (typeof msg.width === "number" && msg.width > 0) displayW = msg.width;
        if (typeof msg.height === "number" && msg.height > 0) displayH = msg.height;
        if (typeof msg.mode === "string") controlMode = msg.mode;
        fitCanvas();
        postToRn({
          t: "viewer/ready",
          browserReady: browserReady,
          width: displayW,
          height: displayH,
          mode: controlMode,
          fps: typeof msg.fps === "number" ? msg.fps : 4,
        });
      } else if (browserReady && msg.t === "source" && requestedSource && msg.source === requestedSource) {
        clearTimeout(sourceTimer);
        awaitingPage = false;
        source = requestedSource;
        requestedSource = null;
        resetSurface();
        postToRn({ t: "viewer/source", source: source });
      } else if (browserReady && msg.t === "browser") {
        if (typeof msg.error === "string") {
          // An old browser frame error can race the desktop acknowledgement.
          if (requestedSource === "desktop") return;
          clearTimeout(sourceTimer);
          requestedSource = null;
          awaitingPage = false;
          if (source === "browser") resetSurface();
          else updateCursorOverlay();
          postToRn({ t: "viewer/browserError", error: msg.error.slice(0, 512) || "Chrome 操作失败" });
        } else if (source === "browser" && !requestedSource && msg.status && ev.data.length <= 1048576) {
          if (awaitingPage) resetSurface();
          awaitingPage = false;
          postToRn({ t: "viewer/browser", status: msg.status });
        }
      } else if (msg.t === "state") {
        if (typeof msg.mode === "string") {
          if (controlMode !== msg.mode) cancelGesture();
          controlMode = msg.mode;
          updateCursorOverlay();
        }
        postToRn({
          t: "viewer/state",
          mode: controlMode,
          fps: typeof msg.fps === "number" ? msg.fps : undefined,
        });
      } else if (msg.t === "revoked") {
        postToRn({ t: "viewer/revoked", reason: typeof msg.reason === "string" ? msg.reason : "" });
      } else if (msg.t === "error") {
        postToRn({
          t: "viewer/error",
          code: typeof msg.code === "string" ? msg.code : undefined,
          message: typeof msg.message === "string" ? msg.message : "Mac 画面流异常",
        });
      }
    };

    ws.onclose = function(ev) {
      clearTimeout(sourceTimer);
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
      var code = typeof ev.code === "number" ? ev.code : 1006;
      var reason = typeof ev.reason === "string" ? ev.reason : "";
      if (code === 4008) {
        postToRn({ t: "viewer/revoked", code: code, reason: reason });
      }
      postToRn({ t: "viewer/closed", code: code, reason: reason });
    };

    ws.onerror = function() {
      // onclose immediately follows with the wire status code.
    };
  }

  window.addEventListener("resize", fitCanvas);
  fitCanvas();
  connect();
})();
</script>
</body>
</html>`;
}
