/* global requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout */
"use strict";

const { toTimecode, formatClock, safeFps } = require("./timecode");

const METADATA_TIMEOUT = 10000;
/** J/L shuttle speeds: each press of the same key moves one step up. */
const SHUTTLE_SPEEDS = [1, 1.5, 2, 3, 4, 8];

/**
 * Video preview with a custom scrubber. Only chooses timestamps; extraction never reads from it.
 * @param {{video: HTMLVideoElement, playBtn: HTMLButtonElement, timecode: HTMLElement, total: HTMLElement,
 *   scrubber: HTMLElement, played: HTMLElement, band: HTMLElement, handle: HTMLElement, hover: HTMLElement, marks: HTMLElement}} el
 * @param {{onLoaded?: () => void, onUnsupported?: (reason: string) => void,
 *   onShuttle?: (state: {direction: number, speed: number}) => void}} hooks
 */
function createPlayer(el, { onLoaded = () => {}, onUnsupported = () => {}, onShuttle = () => {} } = {}) {
  let fps = 25;
  let knownDuration = 0;
  let clipDuration = 0;
  let rate = 1;
  let raf = 0;
  let metaTimer = null;
  let loadToken = 0;
  let dragging = false;
  let resumeAfterDrag = false;
  let ready = false;
  // Shuttle (J/K/L): direction 1 = forward, -1 = reverse, 0 = off. Reverse is driven by seeking,
  // because Chromium can't play backwards.
  let shuttleDir = 0;
  let shuttleLevel = 0;
  let reverseRaf = 0;
  let reverseLast = 0;

  const duration = () => {
    const d = el.video.duration;
    return knownDuration > 0 ? knownDuration : Number.isFinite(d) ? d : 0;
  };

  function render() {
    const total = duration();
    const t = el.video.currentTime || 0;
    const pct = total > 0 ? Math.min(100, (t / total) * 100) : 0;
    el.played.style.width = `${pct}%`;
    el.handle.style.left = `${pct}%`;
    el.timecode.textContent = toTimecode(t, fps);
    el.scrubber.setAttribute("aria-valuenow", String(Math.round(t * 10) / 10));
    if (clipDuration > 0 && total > 0 && ready) {
      const end = Math.min(total, t + clipDuration);
      el.band.style.left = `${pct}%`;
      el.band.style.width = `${Math.max(0.4, ((end - t) / total) * 100)}%`;
      el.band.hidden = false;
    } else {
      el.band.hidden = true;
    }
    const moving = !el.video.paused || shuttleDir < 0;
    el.playBtn.classList.toggle("playing", moving);
    el.playBtn.setAttribute("aria-label", moving ? "Pause" : "Play");
  }

  function loop() {
    render();
    raf = el.video.paused ? 0 : requestAnimationFrame(loop);
  }

  function kick() {
    if (!raf) raf = requestAnimationFrame(loop);
  }

  function clearMetaTimer() {
    if (metaTimer) clearTimeout(metaTimer);
    metaTimer = null;
  }

  /** @param {string} url @param {{fps?: number, duration?: number}} [media] */
  function load(url, media = {}) {
    stopShuttle();
    const token = ++loadToken;
    ready = false;
    fps = safeFps(media.fps);
    knownDuration = media.duration || 0;
    el.video.pause();
    el.video.src = url;
    el.video.load();
    // Loading a new source resets playbackRate to defaultPlaybackRate, so set both.
    el.video.defaultPlaybackRate = rate;
    el.video.playbackRate = rate;
    clearMetaTimer();
    metaTimer = setTimeout(() => {
      if (token === loadToken && !ready) onUnsupported("timeout");
    }, METADATA_TIMEOUT);
    el.total.textContent = formatClock(knownDuration);
    render();
  }

  function unload() {
    stopShuttle();
    loadToken++;
    ready = false;
    clearMetaTimer();
    el.video.pause();
    el.video.removeAttribute("src");
    el.video.load();
    el.total.textContent = "00:00";
    setMarks([]);
    render();
  }

  el.video.addEventListener("loadedmetadata", () => {
    clearMetaTimer();
    // Audio decodes but video does not (e.g. HEVC/ProRes): Chromium reports 0×0.
    if (!el.video.videoWidth) {
      onUnsupported("no-video-track-decoded");
      return;
    }
    ready = true;
    el.scrubber.setAttribute("aria-valuemax", String(Math.round(duration())));
    el.total.textContent = formatClock(duration());
    render();
    onLoaded();
  });
  el.video.addEventListener("error", () => {
    if (!el.video.getAttribute("src")) return;
    clearMetaTimer();
    onUnsupported("decode-error");
  });
  for (const type of ["play", "pause", "seeked", "timeupdate", "ended"]) {
    el.video.addEventListener(type, () => (type === "play" ? kick() : render()));
  }
  // Forward shuttle ends whenever native playback stops (end of video, window hidden, etc.).
  el.video.addEventListener("pause", () => {
    if (shuttleDir > 0) stopShuttle();
  });

  const isReady = () => ready;

  function seekTo(sec) {
    if (!ready) return;
    const total = duration();
    el.video.currentTime = Math.max(0, total > 0 ? Math.min(sec, total - 1 / fps) : sec);
    render();
  }

  function applyRate(value) {
    el.video.preservesPitch = true;
    el.video.defaultPlaybackRate = value;
    el.video.playbackRate = value;
  }

  function stopReverse() {
    if (reverseRaf) cancelAnimationFrame(reverseRaf);
    reverseRaf = 0;
  }

  /** Ends any J/L shuttle and returns to the base speed (the speed buttons). */
  function stopShuttle() {
    const wasActive = shuttleDir !== 0;
    stopReverse();
    shuttleDir = 0;
    shuttleLevel = 0;
    applyRate(rate);
    if (wasActive) onShuttle({ direction: 0, speed: rate });
  }

  function reverseTick(now) {
    if (shuttleDir >= 0) return;
    const speed = SHUTTLE_SPEEDS[shuttleLevel];
    if (!el.video.seeking) {
      const elapsed = reverseLast ? (now - reverseLast) / 1000 : 0;
      reverseLast = now;
      const next = (el.video.currentTime || 0) - elapsed * speed;
      if (next <= 0) {
        el.video.currentTime = 0;
        stopShuttle();
        render();
        return;
      }
      el.video.currentTime = next;
    }
    render();
    reverseRaf = requestAnimationFrame(reverseTick);
  }

  /** J (direction -1) or L (direction 1). Pressing the same key again goes one speed faster. */
  function shuttle(direction) {
    if (!ready) return;
    const moving = direction > 0 ? !el.video.paused && shuttleDir > 0 : shuttleDir < 0;
    shuttleLevel = moving ? Math.min(SHUTTLE_SPEEDS.length - 1, shuttleLevel + 1) : 0;
    shuttleDir = direction;
    const speed = SHUTTLE_SPEEDS[shuttleLevel];
    if (direction > 0) {
      stopReverse();
      applyRate(speed);
      if (el.video.paused) el.video.play().catch(() => {});
    } else {
      el.video.pause();
      if (!reverseRaf) {
        reverseLast = 0;
        reverseRaf = requestAnimationFrame(reverseTick);
      }
    }
    onShuttle({ direction, speed });
    render();
  }

  /** K: stop. */
  function stop() {
    el.video.pause();
    stopShuttle();
    render();
  }

  function togglePlay() {
    if (!ready) return;
    if (shuttleDir !== 0) {
      stop();
      return;
    }
    if (el.video.paused) {
      if (el.video.ended) el.video.currentTime = 0;
      el.video.play().catch(() => {});
    } else el.video.pause();
  }

  function stepFrames(n) {
    if (!ready) return;
    if (shuttleDir !== 0) stopShuttle();
    el.video.pause();
    // Aim at the middle of the target frame so float error never lands on its neighbour.
    const current = Math.floor(el.video.currentTime * fps + 1e-4);
    seekTo((current + n + 0.5) / fps);
  }

  // Scrubbing
  function timeAt(clientX) {
    const rect = el.scrubber.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return ratio * duration();
  }
  el.scrubber.addEventListener("pointerdown", (e) => {
    if (!ready) return;
    dragging = true;
    if (shuttleDir < 0) stopShuttle();
    resumeAfterDrag = !el.video.paused;
    el.video.pause();
    el.scrubber.setPointerCapture(e.pointerId);
    seekTo(timeAt(e.clientX));
  });
  el.scrubber.addEventListener("pointermove", (e) => {
    if (!ready) return;
    const t = timeAt(e.clientX);
    const rect = el.scrubber.getBoundingClientRect();
    el.hover.hidden = false;
    el.hover.style.left = `${e.clientX - rect.left}px`;
    el.hover.textContent = toTimecode(t, fps);
    if (dragging) seekTo(t);
  });
  el.scrubber.addEventListener("pointerleave", () => (el.hover.hidden = true));
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    if (resumeAfterDrag) el.video.play().catch(() => {});
  };
  el.scrubber.addEventListener("pointerup", endDrag);
  el.scrubber.addEventListener("pointercancel", endDrag);
  el.playBtn.addEventListener("click", togglePlay);

  /** Small ticks on the scrubber where grabs were taken. @param {{t: number, kind: string}[]} marks */
  function setMarks(marks) {
    const total = duration();
    el.marks.textContent = "";
    if (!(total > 0)) return;
    for (const mark of marks) {
      const tick = document.createElement("div");
      tick.className = `scrub-mark ${mark.kind}`;
      tick.style.left = `${(mark.t / total) * 100}%`;
      el.marks.appendChild(tick);
    }
  }

  return {
    load,
    unload,
    isReady,
    togglePlay,
    shuttle,
    stop,
    stepFrames,
    seekBy: (sec) => seekTo((el.video.currentTime || 0) + sec),
    seekTo,
    setMarks,
    currentTime: () => el.video.currentTime || 0,
    setMedia(media) {
      if (media.fps) fps = safeFps(media.fps);
      if (media.duration) knownDuration = media.duration;
      el.total.textContent = formatClock(duration());
      render();
    },
    /** Playback speed; pitch is kept so 1.5×/3× audio stays natural. */
    setPlaybackRate(value) {
      rate = value > 0 ? value : 1;
      if (shuttleDir === 0) applyRate(rate);
    },
    setMuted(muted) {
      el.video.muted = muted;
    },
    setClipDuration(sec) {
      clipDuration = sec;
      render();
    },
    destroy() {
      if (raf) cancelAnimationFrame(raf);
      stopReverse();
      clearMetaTimer();
    },
  };
}

module.exports = { createPlayer, SHUTTLE_SPEEDS };
