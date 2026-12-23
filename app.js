(function () {
  "use strict";

  const DATA = window.KARACSONY_DATA;
  if (!DATA || !Array.isArray(DATA.layers) || DATA.layers.length !== 12) {
    console.error("Hiányzó vagy érvénytelen KARACSONY_DATA.");
    return;
  }

  const MIN_ZOOM = 1;
  const MAX_ZOOM = 6;
  const REVEAL_HOLD_BEFORE_MS = 450;
  const REVEAL_FADE_MS = 3200;
  const REVEAL_HOLD_AFTER_MS = 1100;
  const ZOOM_OUT_MS = 2400;

  // DOM references
  const viewport = document.getElementById("viewport");
  const stage = document.getElementById("stage");
  const baseImg = document.getElementById("base-img");
  const layersContainer = document.getElementById("layers-container");
  const dayLabel = document.getElementById("day-label");
  const countdownOverlay = document.getElementById("countdown-overlay");
  const cdDays = document.getElementById("cd-days");
  const cdHours = document.getElementById("cd-hours");
  const cdMinutes = document.getElementById("cd-minutes");
  const cdSeconds = document.getElementById("cd-seconds");
  const soundHint = document.getElementById("sound-hint");
  const replayBtn = document.getElementById("replay-btn");
  const resetBtn = document.getElementById("reset-btn");
  const zoomOutBtn = document.getElementById("zoom-out-btn");
  const zoomInBtn = document.getElementById("zoom-in-btn");
  const playerBar = document.getElementById("player-bar");
  const playBtn = document.getElementById("play-btn");
  const iconPlay = document.getElementById("icon-play");
  const iconPause = document.getElementById("icon-pause");
  const seekBar = document.getElementById("seek-bar");
  const timeDisplay = document.getElementById("time-display");
  const audio = document.getElementById("song-audio");

  // Application state
  let currentState = null;
  let newestLayerEl = null;
  let countdownTimer = null;
  let introTimers = [];
  let cameraRaf = null;
  let introActive = false;
  let unlockListenersActive = false;

  // Layout & camera state
  let vw = 0;
  let vh = 0;
  let baseW = 0;
  let baseH = 0;
  let camera = { zoom: 1, tx: 0, ty: 0 };

  // Pointer & gesture state
  const activePointers = new Map();
  let lastPinchDist = 0;
  let lastPinchMid = null;
  let lastTapTime = 0;
  let lastTapPos = null;
  let pointerDownInfo = null;
  let isSeeking = false;

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  function pad2(num) {
    return String(Math.floor(Math.max(0, num))).padStart(2, "0");
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const total = Math.floor(seconds);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return m + ":" + String(s).padStart(2, "0");
  }

  function getNextDec25(refDate) {
    const year = refDate.getFullYear();
    const targetThisYear = new Date(year, 11, 25, 0, 0, 0, 0);
    if (refDate.getTime() < targetThisYear.getTime()) {
      return targetThisYear;
    }
    return new Date(year + 1, 11, 25, 0, 0, 0, 0);
  }

  function parseLocalDateParam(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const d = new Date(year, month - 1, day, 12, 0, 0, 0);
    if (
      d.getFullYear() !== year ||
      d.getMonth() !== month - 1 ||
      d.getDate() !== day
    ) {
      return null;
    }
    return d;
  }

  function resolveState(now, searchParams) {
    const napParam = (searchParams.get("nap") || "").trim().toLowerCase();
    if (napParam !== "") {
      if (napParam === "0") {
        return {
          mode: "countdown",
          day: 0,
          forced: true,
          targetDate: getNextDec25(now),
        };
      }
      if (napParam === "teljes" || napParam === "13") {
        return {
          mode: "complete",
          day: 12,
          forced: true,
          targetDate: null,
        };
      }
      const parsedDay = Number(napParam);
      if (Number.isInteger(parsedDay) && parsedDay >= 1 && parsedDay <= 12) {
        return {
          mode: "day",
          day: parsedDay,
          forced: true,
          targetDate: null,
        };
      }
    }

    const dateParam = searchParams.get("datum");
    const overrideDate = parseLocalDateParam(dateParam);
    const refDate = overrideDate || now;
    const forced = Boolean(overrideDate);

    const month = refDate.getMonth(); // 0 = Jan, 11 = Dec
    const date = refDate.getDate();

    if (month === 11 && date < 25) {
      return {
        mode: "countdown",
        day: 0,
        forced: forced,
        targetDate: new Date(refDate.getFullYear(), 11, 25, 0, 0, 0, 0),
      };
    }

    if (month === 11 && date >= 25) {
      return {
        mode: "day",
        day: date - 24, // Dec 25 -> 1, Dec 31 -> 7
        forced: forced,
        targetDate: null,
      };
    }

    if (month === 0 && date <= 5) {
      return {
        mode: "day",
        day: date + 7, // Jan 1 -> 8, Jan 5 -> 12
        forced: forced,
        targetDate: null,
      };
    }

    return {
      mode: "complete",
      day: 12,
      forced: forced,
      targetDate: null,
    };
  }

  // Expose resolver for automated verification without affecting normal usage
  window.__KARACSONY_RESOLVE_STATE__ = resolveState;

  // Layout & camera helpers
  function computeFitSize(preserveFocus) {
    const rect = viewport.getBoundingClientRect();
    const newVw = Math.max(1, rect.width);
    const newVh = Math.max(1, rect.height);
    const pad = newVw <= 640 ? 6 : 12;
    const availW = Math.max(1, newVw - pad * 2);
    const availH = Math.max(1, newVh - pad * 2);
    const aspect = DATA.width / DATA.height;

    let newBaseW = availW;
    let newBaseH = newBaseW / aspect;
    if (newBaseH > availH) {
      newBaseH = availH;
      newBaseW = newBaseH * aspect;
    }

    let focusNormX = 0.5;
    let focusNormY = 0.5;
    if (preserveFocus && baseW > 0 && baseH > 0 && camera.zoom > 1.01) {
      focusNormX = (vw / 2 - camera.tx) / (baseW * camera.zoom);
      focusNormY = (vh / 2 - camera.ty) / (baseH * camera.zoom);
    }

    vw = newVw;
    vh = newVh;
    baseW = newBaseW;
    baseH = newBaseH;

    stage.style.width = baseW + "px";
    stage.style.height = baseH + "px";

    if (preserveFocus && camera.zoom > 1.01) {
      const tx = vw / 2 - focusNormX * baseW * camera.zoom;
      const ty = vh / 2 - focusNormY * baseH * camera.zoom;
      camera = clampCamera(camera.zoom, tx, ty);
    } else {
      camera = fitCamera();
    }
    applyCamera();
  }

  function clampCamera(zoom, tx, ty) {
    const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const scaledW = baseW * z;
    const scaledH = baseH * z;

    let nx = tx;
    let ny = ty;

    if (scaledW <= vw) {
      nx = (vw - scaledW) / 2;
    } else {
      nx = clamp(tx, vw - scaledW, 0);
    }

    if (scaledH <= vh) {
      ny = (vh - scaledH) / 2;
    } else {
      ny = clamp(ty, vh - scaledH, 0);
    }

    return { zoom: z, tx: nx, ty: ny };
  }

  function fitCamera() {
    return clampCamera(1, (vw - baseW) / 2, (vh - baseH) / 2);
  }

  function cameraForFocus(focus) {
    const cx = focus.x + focus.w / 2;
    const cy = focus.y + focus.h / 2;

    const targetW = Math.max(focus.w * 1.45, 0.14);
    const targetH = Math.max(focus.h * 1.45, 0.14);

    const zoomX = (vw * 0.78) / (targetW * baseW);
    const zoomY = (vh * 0.78) / (targetH * baseH);
    const z = clamp(Math.min(zoomX, zoomY), 1.35, 5.2);

    const tx = vw / 2 - cx * baseW * z;
    const ty = vh / 2 - cy * baseH * z;
    return clampCamera(z, tx, ty);
  }

  function applyCamera() {
    stage.style.transform =
      "translate3d(" + camera.tx.toFixed(2) + "px, " + camera.ty.toFixed(2) + "px, 0) scale(" + camera.zoom.toFixed(4) + ")";

    const zoomed = camera.zoom > 1.03;
    viewport.classList.toggle("is-zoomed", zoomed);
    zoomOutBtn.disabled = camera.zoom <= MIN_ZOOM + 0.01;
    zoomInBtn.disabled = camera.zoom >= MAX_ZOOM - 0.01;
    resetBtn.hidden = !zoomed;
  }

  function stopCameraAnimation() {
    if (cameraRaf !== null) {
      cancelAnimationFrame(cameraRaf);
      cameraRaf = null;
    }
  }

  function animateCamera(targetCam, durationMs, onDone) {
    stopCameraAnimation();
    const startCam = { zoom: camera.zoom, tx: camera.tx, ty: camera.ty };
    const endCam = clampCamera(targetCam.zoom, targetCam.tx, targetCam.ty);

    // Interpolate normalized focal point smoothly along with logarithmic zoom
    const startCenterX = (vw / 2 - startCam.tx) / (baseW * startCam.zoom);
    const startCenterY = (vh / 2 - startCam.ty) / (baseH * startCam.zoom);
    const endCenterX = (vw / 2 - endCam.tx) / (baseW * endCam.zoom);
    const endCenterY = (vh / 2 - endCam.ty) / (baseH * endCam.zoom);

    const startTime = performance.now();

    function step(now) {
      const elapsed = now - startTime;
      const t = clamp(elapsed / durationMs, 0, 1);
      const e = easeInOutCubic(t);

      const z = startCam.zoom * Math.pow(endCam.zoom / startCam.zoom, e);
      const cx = startCenterX + (endCenterX - startCenterX) * e;
      const cy = startCenterY + (endCenterY - startCenterY) * e;
      const tx = vw / 2 - cx * baseW * z;
      const ty = vh / 2 - cy * baseH * z;

      camera = clampCamera(z, tx, ty);
      applyCamera();

      if (t < 1) {
        cameraRaf = requestAnimationFrame(step);
      } else {
        cameraRaf = null;
        if (typeof onDone === "function") onDone();
      }
    }

    cameraRaf = requestAnimationFrame(step);
  }

  function zoomAroundPoint(targetZoom, vx, vy) {
    const zNew = clamp(targetZoom, MIN_ZOOM, MAX_ZOOM);
    const imgX = (vx - camera.tx) / camera.zoom;
    const imgY = (vy - camera.ty) / camera.zoom;
    const tx = vx - imgX * zNew;
    const ty = vy - imgY * zNew;
    camera = clampCamera(zNew, tx, ty);
    applyCamera();
  }

  function animateZoomAroundPoint(targetZoom, vx, vy, durationMs) {
    const zNew = clamp(targetZoom, MIN_ZOOM, MAX_ZOOM);
    const imgX = (vx - camera.tx) / camera.zoom;
    const imgY = (vy - camera.ty) / camera.zoom;
    const tx = vx - imgX * zNew;
    const ty = vy - imgY * zNew;
    animateCamera({ zoom: zNew, tx: tx, ty: ty }, durationMs);
  }

  // Intro reveal choreography
  function clearIntroTimers() {
    while (introTimers.length > 0) {
      clearTimeout(introTimers.pop());
    }
  }

  function cancelIntroAndAnimation() {
    stopCameraAnimation();
    clearIntroTimers();
    if (introActive) {
      introActive = false;
      if (newestLayerEl) {
        // Finish fading the newest layer in smoothly so the user sees it clearly
        const computedOpacity = parseFloat(getComputedStyle(newestLayerEl).opacity);
        if (computedOpacity < 0.99) {
          newestLayerEl.classList.remove("is-revealing", "is-visible");
          newestLayerEl.classList.add("is-finishing");
        }
      }
    }
  }

  function playRevealSequence() {
    if (!currentState || currentState.mode !== "day" || !newestLayerEl) return;

    clearIntroTimers();
    stopCameraAnimation();
    introActive = true;

    const layerInfo = DATA.layers[currentState.day - 1];

    // Reset newest layer to invisible cleanly (without transition)
    newestLayerEl.classList.remove("is-visible", "is-finishing");
    newestLayerEl.classList.add("is-revealing");
    // Force style reflow so opacity: 0 is committed before the transition starts
    void newestLayerEl.offsetWidth;

    // Snap immediately to zoomed-in region of today's new element
    camera = cameraForFocus(layerInfo.focus);
    applyCamera();
    stage.classList.add("is-ready");

    // 1. Hold briefly, then fade the new artwork in smoothly
    introTimers.push(
      setTimeout(function () {
        if (!introActive || !newestLayerEl) return;
        newestLayerEl.classList.add("is-visible");
      }, REVEAL_HOLD_BEFORE_MS)
    );

    // 2. After fade completes and a short pause, glide smoothly out to full view
    introTimers.push(
      setTimeout(function () {
        if (!introActive) return;
        animateCamera(fitCamera(), ZOOM_OUT_MS, function () {
          introActive = false;
        });
      }, REVEAL_HOLD_BEFORE_MS + REVEAL_FADE_MS + REVEAL_HOLD_AFTER_MS)
    );
  }

  // Image preloading helper
  function waitForImage(imgEl, timeoutMs) {
    return new Promise(function (resolve) {
      let settled = false;
      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      }
      const timer = setTimeout(finish, timeoutMs);

      function decodeThenFinish() {
        if (typeof imgEl.decode === "function") {
          imgEl.decode().then(finish, finish);
        } else {
          finish();
        }
      }

      if (imgEl.complete) {
        if (imgEl.naturalWidth > 0) {
          decodeThenFinish();
        } else {
          finish();
        }
      } else {
        imgEl.addEventListener("load", decodeThenFinish, { once: true });
        imgEl.addEventListener("error", finish, { once: true });
      }
    });
  }

  // Countdown logic
  function stopCountdown() {
    if (countdownTimer !== null) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }

  function startCountdown(targetDate, forced) {
    stopCountdown();
    function update() {
      const diff = targetDate.getTime() - Date.now();
      if (diff <= 0) {
        cdDays.textContent = "0";
        cdHours.textContent = "00";
        cdMinutes.textContent = "00";
        cdSeconds.textContent = "00";
        stopCountdown();
        if (!forced) {
          // Automatically transition to Day 1 at midnight Dec 25!
          initView();
        }
        return;
      }

      const totalSec = Math.floor(diff / 1000);
      const days = Math.floor(totalSec / 86400);
      const hours = Math.floor((totalSec % 86400) / 3600);
      const minutes = Math.floor((totalSec % 3600) / 60);
      const seconds = totalSec % 60;

      cdDays.textContent = String(days);
      cdHours.textContent = pad2(hours);
      cdMinutes.textContent = pad2(minutes);
      cdSeconds.textContent = pad2(seconds);
    }

    update();
    countdownTimer = setInterval(update, 250);
  }

  // Audio player
  function updatePlayIcons(isPlaying) {
    iconPlay.hidden = isPlaying;
    iconPause.hidden = !isPlaying;
    playBtn.setAttribute("aria-label", isPlaying ? "Szünet" : "Lejátszás");
    playBtn.setAttribute("aria-pressed", isPlaying ? "true" : "false");
  }

  function updateSeekVisual() {
    const dur = audio.duration;
    const cur = audio.currentTime;
    if (Number.isFinite(dur) && dur > 0) {
      const pct = clamp((cur / dur) * 100, 0, 100);
      if (!isSeeking) {
        seekBar.value = String(pct);
      }
      seekBar.style.setProperty("--progress", pct.toFixed(2) + "%");
      timeDisplay.textContent = formatTime(cur) + " / " + formatTime(dur);
    } else {
      seekBar.value = "0";
      seekBar.style.setProperty("--progress", "0%");
      timeDisplay.textContent = formatTime(cur) + " / 0:00";
    }
  }

  function clearAutoplayFallback() {
    soundHint.hidden = true;
    playBtn.classList.remove("needs-interaction");
    if (unlockListenersActive) {
      document.removeEventListener("click", handleUnlockGesture, true);
      document.removeEventListener("touchend", handleUnlockGesture, true);
      document.removeEventListener("keydown", handleUnlockGesture, true);
      unlockListenersActive = false;
    }
  }

  function handleUnlockGesture(e) {
    if (e.target && typeof e.target.closest === "function" && e.target.closest("#play-btn")) {
      clearAutoplayFallback();
      return;
    }
    if (!audio.src || (!audio.paused && !audio.ended)) {
      clearAutoplayFallback();
      return;
    }
    if (audio.ended) {
      audio.currentTime = 0;
    }
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise.then(
        function () {
          clearAutoplayFallback();
        },
        function () {
          // Keep fallback active if browser still rejects playback (e.g., non-activating key)
        }
      );
    } else {
      clearAutoplayFallback();
    }
  }

  function installAutoplayFallback() {
    if (!audio.src) {
      clearAutoplayFallback();
      return;
    }
    soundHint.hidden = false;
    playBtn.classList.add("needs-interaction");
    if (!unlockListenersActive) {
      document.addEventListener("click", handleUnlockGesture, true);
      document.addEventListener("touchend", handleUnlockGesture, true);
      document.addEventListener("keydown", handleUnlockGesture, true);
      unlockListenersActive = true;
    }
  }

  function attemptAutoplay() {
    if (!audio.src) {
      clearAutoplayFallback();
      return;
    }
    if (audio.ended) {
      audio.currentTime = 0;
    }
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.then === "function") {
      playPromise.then(
        function () {
          clearAutoplayFallback();
        },
        function () {
          installAutoplayFallback();
        }
      );
    } else {
      clearAutoplayFallback();
    }
  }

  playBtn.addEventListener("click", function () {
    if (!audio.src) return;
    if (audio.paused || audio.ended) {
      clearAutoplayFallback();
      if (audio.ended) {
        audio.currentTime = 0;
      }
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(function (err) {
          console.warn("Hang lejátszása sikertelen:", err);
          updatePlayIcons(false);
        });
      }
    } else {
      audio.pause();
    }
  });

  audio.addEventListener("play", function () {
    clearAutoplayFallback();
    updatePlayIcons(true);
  });

  audio.addEventListener("pause", function () {
    updatePlayIcons(false);
  });

  audio.addEventListener("ended", function () {
    audio.currentTime = 0;
    updatePlayIcons(false);
    updateSeekVisual();
  });

  audio.addEventListener("loadedmetadata", updateSeekVisual);
  audio.addEventListener("durationchange", updateSeekVisual);
  audio.addEventListener("timeupdate", updateSeekVisual);

  seekBar.addEventListener("input", function () {
    isSeeking = true;
    const pct = clamp(parseFloat(seekBar.value) || 0, 0, 100);
    seekBar.style.setProperty("--progress", pct.toFixed(2) + "%");
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      timeDisplay.textContent = formatTime((pct / 100) * audio.duration) + " / " + formatTime(audio.duration);
    }
  });

  seekBar.addEventListener("change", function () {
    const pct = clamp(parseFloat(seekBar.value) || 0, 0, 100);
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      audio.currentTime = (pct / 100) * audio.duration;
    }
    isSeeking = false;
    updateSeekVisual();
  });

  // View control buttons
  zoomInBtn.addEventListener("click", function () {
    cancelIntroAndAnimation();
    animateZoomAroundPoint(camera.zoom * 1.5, vw / 2, vh / 2, 260);
  });

  zoomOutBtn.addEventListener("click", function () {
    cancelIntroAndAnimation();
    animateZoomAroundPoint(camera.zoom / 1.5, vw / 2, vh / 2, 260);
  });

  resetBtn.addEventListener("click", function () {
    cancelIntroAndAnimation();
    animateCamera(fitCamera(), 380);
  });

  replayBtn.addEventListener("click", function () {
    playRevealSequence();
    if (audio.src) {
      audio.currentTime = 0;
      attemptAutoplay();
    }
  });

  // Wheel zoom (desktop)
  viewport.addEventListener(
    "wheel",
    function (e) {
      e.preventDefault();
      cancelIntroAndAnimation();
      const rect = viewport.getBoundingClientRect();
      const vx = e.clientX - rect.left;
      const vy = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.0018);
      zoomAroundPoint(camera.zoom * factor, vx, vy);
    },
    { passive: false }
  );

  // Unified Pointer Events for mouse drag, single-finger pan, pinch-to-zoom, and double-tap zoom
  function getPointerDist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function getPointerMid(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  viewport.addEventListener("pointerdown", function (e) {
    if (
      e.target.closest(".view-controls") ||
      e.target.closest(".countdown-overlay") ||
      e.target.closest(".sound-hint")
    ) {
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0) return;

    const rect = viewport.getBoundingClientRect();
    const pt = { x: e.clientX - rect.left, y: e.clientY - rect.top };

    viewport.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, pt);

    if (activePointers.size === 1) {
      pointerDownInfo = {
        id: e.pointerId,
        startX: pt.x,
        startY: pt.y,
        lastX: pt.x,
        lastY: pt.y,
        moved: false,
      };
      viewport.classList.toggle("is-dragging", camera.zoom > 1.03);
    } else if (activePointers.size === 2) {
      cancelIntroAndAnimation();
      const pts = Array.from(activePointers.values());
      lastPinchDist = getPointerDist(pts[0], pts[1]);
      lastPinchMid = getPointerMid(pts[0], pts[1]);
      pointerDownInfo = null;
      viewport.classList.add("is-dragging");
    }
  });

  viewport.addEventListener("pointermove", function (e) {
    if (!activePointers.has(e.pointerId)) return;

    const rect = viewport.getBoundingClientRect();
    const pt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    activePointers.set(e.pointerId, pt);

    if (activePointers.size === 2) {
      const pts = Array.from(activePointers.values());
      const dist = getPointerDist(pts[0], pts[1]);
      const mid = getPointerMid(pts[0], pts[1]);

      if (lastPinchDist > 0 && lastPinchMid) {
        const dx = mid.x - lastPinchMid.x;
        const dy = mid.y - lastPinchMid.y;
        const scaleRatio = dist / lastPinchDist;

        const imgX = (lastPinchMid.x - camera.tx) / camera.zoom;
        const imgY = (lastPinchMid.y - camera.ty) / camera.zoom;
        const zNew = clamp(camera.zoom * scaleRatio, MIN_ZOOM, MAX_ZOOM);
        const tx = mid.x - imgX * zNew + dx;
        const ty = mid.y - imgY * zNew + dy;

        camera = clampCamera(zNew, tx, ty);
        applyCamera();
      }

      lastPinchDist = dist;
      lastPinchMid = mid;
      return;
    }

    if (activePointers.size === 1 && pointerDownInfo && pointerDownInfo.id === e.pointerId) {
      const totalMove = Math.hypot(pt.x - pointerDownInfo.startX, pt.y - pointerDownInfo.startY);
      if (totalMove > 5) {
        pointerDownInfo.moved = true;
        cancelIntroAndAnimation();
      }

      if (pointerDownInfo.moved && camera.zoom > 1.01) {
        const dx = pt.x - pointerDownInfo.lastX;
        const dy = pt.y - pointerDownInfo.lastY;
        camera = clampCamera(camera.zoom, camera.tx + dx, camera.ty + dy);
        applyCamera();
        viewport.classList.add("is-dragging");
      }

      pointerDownInfo.lastX = pt.x;
      pointerDownInfo.lastY = pt.y;
    }
  });

  function endPointer(e) {
    if (!activePointers.has(e.pointerId)) return;

    const wasSingleTap =
      activePointers.size === 1 &&
      pointerDownInfo &&
      pointerDownInfo.id === e.pointerId &&
      !pointerDownInfo.moved;

    const tapPos = wasSingleTap ? activePointers.get(e.pointerId) : null;

    activePointers.delete(e.pointerId);

    if (activePointers.size < 2) {
      lastPinchDist = 0;
      lastPinchMid = null;
    }

    if (activePointers.size === 1) {
      const remaining = activePointers.entries().next().value;
      pointerDownInfo = {
        id: remaining[0],
        startX: remaining[1].x,
        startY: remaining[1].y,
        lastX: remaining[1].x,
        lastY: remaining[1].y,
        moved: true,
      };
    } else if (activePointers.size === 0) {
      pointerDownInfo = null;
      viewport.classList.remove("is-dragging");
    }

    if (wasSingleTap && tapPos) {
      const now = performance.now();
      const closeInTime = now - lastTapTime < 300;
      const closeInSpace = lastTapPos && Math.hypot(tapPos.x - lastTapPos.x, tapPos.y - lastTapPos.y) < 34;

      if (closeInTime && closeInSpace) {
        lastTapTime = 0;
        lastTapPos = null;
        cancelIntroAndAnimation();
        if (camera.zoom < 1.5) {
          animateZoomAroundPoint(2.8, tapPos.x, tapPos.y, 320);
        } else {
          animateCamera(fitCamera(), 340);
        }
      } else {
        lastTapTime = now;
        lastTapPos = tapPos;
        if (introActive) {
          // Single tap during the intro lets the user immediately take over cleanly
          cancelIntroAndAnimation();
        }
      }
    }
  }

  viewport.addEventListener("pointerup", endPointer);
  viewport.addEventListener("pointercancel", endPointer);

  // Resize & orientation handling
  function handleResize() {
    computeFitSize(true);
  }
  window.addEventListener("resize", handleResize);
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(handleResize);
    ro.observe(viewport);
  }

  // Initialization
  async function initView() {
    clearIntroTimers();
    stopCameraAnimation();
    stopCountdown();
    clearAutoplayFallback();
    introActive = false;
    newestLayerEl = null;

    audio.pause();
    updatePlayIcons(false);

    const searchParams = new URLSearchParams(window.location.search);
    currentState = resolveState(new Date(), searchParams);

    // Clear old layers
    layersContainer.innerHTML = "";
    stage.classList.remove("is-ready");
    baseImg.src = DATA.baseImage;

    // Configure UI for current mode
    if (currentState.mode === "countdown") {
      dayLabel.hidden = true;
      countdownOverlay.hidden = false;
      playerBar.hidden = true;
      replayBtn.hidden = true;
      audio.removeAttribute("src");
      startCountdown(currentState.targetDate, currentState.forced);
    } else if (currentState.mode === "day") {
      dayLabel.textContent = "Karácsony " + currentState.day + ". napja";
      dayLabel.hidden = false;
      countdownOverlay.hidden = true;
      playerBar.hidden = false;
      replayBtn.hidden = false;
      const layerInfo = DATA.layers[currentState.day - 1];
      audio.src = layerInfo.audio;
      audio.load();
      updateSeekVisual();
    } else {
      dayLabel.textContent = "Karácsony tizenkét napja";
      dayLabel.hidden = false;
      countdownOverlay.hidden = true;
      playerBar.hidden = false;
      replayBtn.hidden = true;
      const layerInfo = DATA.layers[11];
      audio.src = layerInfo.audio;
      audio.load();
      updateSeekVisual();
    }

    const imagePromises = [waitForImage(baseImg, 4000)];

    if (currentState.day > 0) {
      for (let d = 1; d <= currentState.day; d++) {
        const layerInfo = DATA.layers[d - 1];
        const img = document.createElement("img");
        img.className = "day-layer";
        img.src = layerInfo.image;
        img.alt = "";
        img.draggable = false;
        img.style.left = (layerInfo.crop.x * 100).toFixed(5) + "%";
        img.style.top = (layerInfo.crop.y * 100).toFixed(5) + "%";
        img.style.width = (layerInfo.crop.w * 100).toFixed(5) + "%";
        img.style.height = (layerInfo.crop.h * 100).toFixed(5) + "%";

        if (currentState.mode === "day" && d === currentState.day) {
          img.classList.add("is-revealing");
          newestLayerEl = img;
        }

        layersContainer.appendChild(img);
        imagePromises.push(waitForImage(img, 4000));
      }
    }

    computeFitSize(false);

    await Promise.all(imagePromises);

    computeFitSize(false);

    if (currentState.mode === "day" && newestLayerEl) {
      playRevealSequence();
      attemptAutoplay();
    } else {
      camera = fitCamera();
      applyCamera();
      stage.classList.add("is-ready");
      if (currentState.mode === "complete") {
        attemptAutoplay();
      }
    }
  }

  initView();
})();
