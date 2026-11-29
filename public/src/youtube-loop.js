// Pure state, timing, formatting, and persistence helpers for YouTube A-B section looping.
// Ported from MemoSuite's ytLoop.ts so both YouTubePane and Node unit tests share one logic path.

export const YT_LOOP_MIN_SPAN = 0.5;
export const YT_LOOP_SEEK_COOLDOWN_MS = 350;
export const YT_LOOP_END_TOLERANCE = 0.06;
export const YT_LOOP_COUNT_PRESETS = Object.freeze([0, 3, 5, 10]);

const LOOP_KEY_PREFIX = 'librememo-yt-loop-';

export const EMPTY_YT_LOOP = Object.freeze({
  start: null,
  end: null,
  active: false,
  maxCount: 0,
  completed: 0,
});

export function clearLoopState() {
  return { ...EMPTY_YT_LOOP };
}

/** Round to 0.1 s precision and clamp to [0, duration] when duration is known. */
export function clampLoopSec(seconds, duration) {
  if (!Number.isFinite(seconds)) return 0;
  let v = Math.max(0, seconds);
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
    v = Math.min(duration, v);
  }
  return Math.round(v * 10) / 10;
}

/** True when both A and B are set and separated by at least YT_LOOP_MIN_SPAN. */
export function hasValidLoopRange(state) {
  return state?.start !== null
    && state?.end !== null
    && Number.isFinite(state.start)
    && Number.isFinite(state.end)
    && (state.end - state.start) >= YT_LOOP_MIN_SPAN - 1e-6;
}

/**
 * Format seconds as m:ss or h:mm:ss, showing .d tenths only when non-zero
 * so whole-second marks stay clean ("1:05") while 0.5 s fine-tuning is visible ("1:05.5").
 */
export function formatLoopTime(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '--:--';
  const safe = Math.max(0, Math.round(seconds * 10) / 10);
  const totalTenths = Math.round(safe * 10);
  const tenths = totalTenths % 10;
  const whole = Math.floor(totalTenths / 10);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const frac = tenths > 0 ? `.${tenths}` : '';
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${frac}`;
  return `${m}:${String(s).padStart(2, '0')}${frac}`;
}

/** Parse "90", "90.5", "1:30", "1:30.5", or "1:02:03.5" into clamped seconds. */
export function parseLoopTime(input, duration) {
  const raw = String(input ?? '').trim();
  if (!raw) return null;
  let total;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    total = Number.parseFloat(raw);
  } else {
    const parts = raw.split(':').map(p => p.trim());
    if (parts.length < 2 || parts.length > 3) return null;
    for (let i = 0; i < parts.length - 1; i++) {
      if (!/^\d+$/.test(parts[i])) return null;
    }
    const last = parts[parts.length - 1];
    if (!/^\d+(?:\.\d+)?$/.test(last)) return null;
    const sec = Number.parseFloat(last);
    if (sec >= 60) return null;
    if (parts.length === 2) {
      total = Number.parseInt(parts[0], 10) * 60 + sec;
    } else {
      const min = Number.parseInt(parts[1], 10);
      if (min >= 60) return null;
      total = Number.parseInt(parts[0], 10) * 3600 + min * 60 + sec;
    }
  }
  if (!Number.isFinite(total) || total < 0) return null;
  return clampLoopSec(total, duration);
}

/** Ensure start < end with at least YT_LOOP_MIN_SPAN separation inside [0, duration]. */
export function normalizeLoopEndpoints(rawStart, rawEnd, duration) {
  if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) return null;
  const hasDur = typeof duration === 'number' && Number.isFinite(duration) && duration > 0;
  if (hasDur && duration < YT_LOOP_MIN_SPAN) return null;
  let a = clampLoopSec(Math.min(rawStart, rawEnd), duration);
  let b = clampLoopSec(Math.max(rawStart, rawEnd), duration);
  if (b - a < YT_LOOP_MIN_SPAN) {
    const expandedB = clampLoopSec(a + YT_LOOP_MIN_SPAN, duration);
    if (expandedB - a >= YT_LOOP_MIN_SPAN - 1e-6) {
      b = expandedB;
    } else {
      b = hasDur ? clampLoopSec(duration, duration) : clampLoopSec(b, duration);
      a = clampLoopSec(b - YT_LOOP_MIN_SPAN, duration);
    }
  }
  if (b - a < YT_LOOP_MIN_SPAN - 1e-6) return null;
  return { start: a, end: b };
}

/** Mark point A at `time`. If an existing B is already after A, preserve it; if A >= B, clear B so user can set a new end. */
export function setLoopPointA(state, time, duration) {
  const a = clampLoopSec(time, duration);
  if (state.end !== null && state.end - a >= YT_LOOP_MIN_SPAN - 1e-6) {
    return { ...state, start: a, completed: 0 };
  }
  return { ...state, start: a, end: null, active: false, completed: 0 };
}

/**
 * Mark point B at `time` and activate looping.
 * - If A was unset and `time >= YT_LOOP_MIN_SPAN`, defaults A to 0:00 so pressing `]` alone loops [0, B].
 * - If B < A, swaps endpoints cleanly so marking B before A still works.
 */
export function setLoopPointB(state, time, duration) {
  const b = clampLoopSec(time, duration);
  if (state.start === null) {
    if (b < YT_LOOP_MIN_SPAN) return state;
    const norm = normalizeLoopEndpoints(0, b, duration);
    if (!norm) return state;
    return { ...state, start: norm.start, end: norm.end, active: true, completed: 0 };
  }
  const norm = normalizeLoopEndpoints(state.start, b, duration);
  if (!norm) return state;
  return { ...state, start: norm.start, end: norm.end, active: true, completed: 0 };
}

/** Directly edit point A or B without ever inverting A > B. */
export function updateLoopEndpoint(state, which, newTime, duration) {
  const clamped = clampLoopSec(newTime, duration);
  if (which === 'start') {
    if (state.end === null) {
      return { ...state, start: clamped, completed: 0 };
    }
    const maxA = clampLoopSec(state.end - YT_LOOP_MIN_SPAN, duration);
    const nextA = Math.min(clamped, maxA);
    if (state.end - nextA < YT_LOOP_MIN_SPAN - 1e-6) return state;
    return { ...state, start: nextA, completed: 0 };
  }
  if (state.start === null) {
    return setLoopPointB(state, clamped, duration);
  }
  const minB = clampLoopSec(state.start + YT_LOOP_MIN_SPAN, duration);
  const nextB = Math.max(clamped, minB);
  if (nextB - state.start < YT_LOOP_MIN_SPAN - 1e-6) return state;
  return { ...state, end: nextB, completed: 0 };
}

/** Fine-tune point A or B by `delta` seconds (e.g. -0.5, +0.5). */
export function nudgeLoopPoint(state, which, delta, duration) {
  const base = which === 'start' ? state.start : state.end;
  if (base === null) return state;
  return updateLoopEndpoint(state, which, base + delta, duration);
}

/** Toggle active on/off while preserving saved A & B points. */
export function toggleLoopActive(state) {
  if (!hasValidLoopRange(state)) return { ...state, active: false };
  const nextActive = !state.active;
  return { ...state, active: nextActive, completed: nextActive ? 0 : state.completed };
}

/** Set repeat count cap (0 = infinite) and reset pass counter. */
export function setLoopMaxCount(state, maxCount) {
  const clean = Number.isFinite(maxCount) && maxCount > 0 ? Math.min(999, Math.floor(maxCount)) : 0;
  return { ...state, maxCount: clean, completed: 0 };
}

/**
 * Evaluate whether playback should jump back to A or finish a finite repeat cycle.
 * Respects a short cooldown after the previous loop seek so lagged YouTube IFrame
 * `getCurrentTime()` readings cannot double-increment the repeat counter.
 */
export function evaluateLoopTick(state, currentTime, { nowMs, lastSeekMs, ended = false } = {}) {
  if (!state.active || !hasValidLoopRange(state)) {
    return { action: 'none', nextState: state };
  }
  const end = state.end;
  if (!ended && (nowMs - lastSeekMs) < YT_LOOP_SEEK_COOLDOWN_MS) {
    return { action: 'none', nextState: state };
  }
  const reachedEnd = Boolean(ended) || (Number.isFinite(currentTime) && currentTime >= end - YT_LOOP_END_TOLERANCE);
  if (!reachedEnd) {
    return { action: 'none', nextState: state };
  }
  const nextCompleted = state.completed + 1;
  if (state.maxCount > 0 && nextCompleted >= state.maxCount) {
    return {
      action: 'complete',
      nextState: { ...state, active: false, completed: nextCompleted },
    };
  }
  return {
    action: 'seek_start',
    nextState: { ...state, completed: nextCompleted },
  };
}

/** True when an explicit user seek moves beyond B while a loop is active, meaning we should pause the loop instead of trapping the user. */
export function shouldPauseLoopOnManualSeek(state, targetTime) {
  if (!state.active || state.end === null || !Number.isFinite(targetTime)) return false;
  return targetTime > state.end + 0.25;
}

/** Load a previously remembered loop range for `videoId` (always starts inactive so reopening a document never traps playback). */
export function loadSavedYtLoop(videoId, storage = globalThis.localStorage) {
  if (!videoId || !storage) return clearLoopState();
  try {
    const raw = storage.getItem(`${LOOP_KEY_PREFIX}${videoId}`);
    if (!raw) return clearLoopState();
    const parsed = JSON.parse(raw);
    const start = typeof parsed?.start === 'number' && Number.isFinite(parsed.start) && parsed.start >= 0
      ? clampLoopSec(parsed.start) : null;
    const end = typeof parsed?.end === 'number' && Number.isFinite(parsed.end) && parsed.end >= 0
      ? clampLoopSec(parsed.end) : null;
    const maxCount = typeof parsed?.maxCount === 'number' && Number.isFinite(parsed.maxCount) && parsed.maxCount > 0
      ? Math.min(999, Math.floor(parsed.maxCount)) : 0;
    if (start !== null && end !== null) {
      const norm = normalizeLoopEndpoints(start, end);
      if (!norm) return clearLoopState();
      return { start: norm.start, end: norm.end, active: false, maxCount, completed: 0 };
    }
    return { start, end: null, active: false, maxCount, completed: 0 };
  } catch {
    return clearLoopState();
  }
}

/** Persist the video's A-B range & repeat count locally; remove key once cleared. */
export function saveYtLoop(videoId, state, storage = globalThis.localStorage) {
  if (!videoId || !storage) return;
  try {
    if (state.start === null && state.end === null) {
      storage.removeItem(`${LOOP_KEY_PREFIX}${videoId}`);
      return;
    }
    storage.setItem(`${LOOP_KEY_PREFIX}${videoId}`, JSON.stringify({
      start: state.start,
      end: state.end,
      maxCount: state.maxCount,
    }));
  } catch { /* ignore storage quota or private mode */ }
}
