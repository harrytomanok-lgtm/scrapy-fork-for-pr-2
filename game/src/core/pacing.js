/**
 * Frame pacing (frame cap) for the rAF driver of core/loop: decides on each vsync whether to present a frame so that
 * at most `capFps` frames per second are presented, evenly spread over the display's vsyncs.
 *
 * When the display's refresh rate is (within SNAP) a whole multiple of the cap - 60 and 120 Hz screens, and the real
 * ones that run at 60.3 or 120.8 Hz - every k-th refresh is presented, counted, so the frames are perfectly even
 * (60 Hz: every vsync; 120 Hz: every second vsync), at refresh / k frames per second. A strict long-run average of
 * exactly the cap cannot be met on such a screen without an odd frame now and then: the earlier accumulator held one
 * frame for three refreshes about every 60 frames at 121 Hz, and skipped a refresh about every 200 frames at 60.3 Hz
 * (found from a real phone's device report).
 *
 * Otherwise (90 Hz: 2-1-2-1 vsyncs; 144 Hz: 2-3-2-3...) a time accumulator collects the real time of every vsync, and
 * a frame is presented when it reaches the cap interval minus half a vsync (rounding to the nearest vsync, so
 * timestamp jitter never drops a frame); the interval is then subtracted, which keeps the long-run average at the cap.
 * The carried remainder is clamped to half a vsync so a long frame never causes a burst.
 *
 * The refresh period is estimated from the rAF intervals twice: `vsync` follows shorter intervals quickly (a lower
 * bound that ignores dropped frames), and `mean` averages the intervals near it (the rate itself). Pure and
 * allocation-free: Node tests drive it with synthetic intervals.
 * @module core/pacing
 */

/** Frame cap during play (frames per second). */
export const PLAY_FPS_CAP = 60;
/** Frame cap while the game is paused or a blocking screen is open (frames per second). */
export const PAUSED_FPS_CAP = 30;
/** A refresh rate within this share of a whole multiple of the cap presents every k-th refresh. */
export const SNAP = 0.06;

/**
 * @typedef {object} Pacer
 * @property {number} acc        accumulated real seconds toward the next presented frame
 * @property {number} elapsed    real seconds since the last presented frame (handed to the frame pass)
 * @property {number} vsync      estimated display refresh period in seconds, a lower bound (0 until the first interval)
 * @property {number} mean       average refresh period in seconds, from the intervals near `vsync` (0 until known)
 * @property {number} ticks      refreshes counted since the last presented frame (whole-multiple mode)
 */

/** @returns {Pacer} */
export function createPacer() {
  return { acc: 0, elapsed: 0, vsync: 0, mean: 0, ticks: 0 };
}

/** @param {Pacer} p */
export function resetPacer(p) {
  p.acc = 0;
  p.elapsed = 0;
  p.ticks = 0;
}

/**
 * The number of refreshes per presented frame when the display is a whole multiple of the cap, else 0.
 * @param {Pacer} p @param {number} capFps
 * @returns {number}
 */
export function snapCount(p, capFps) {
  if (!(capFps > 0) || !(p.mean > 0)) return 0;
  const ratio = 1 / capFps / p.mean;
  const k = Math.round(ratio);
  return k >= 1 && Math.abs(ratio - k) <= SNAP * k ? k : 0;
}

/**
 * Feed one vsync (rAF) interval.
 * @param {Pacer} p
 * @param {number} dt      real seconds since the previous rAF callback
 * @param {number} capFps  frames per second to present at most; 0 (or less) presents every vsync
 * @returns {number} the real seconds to hand to the frame pass when this vsync presents a frame, or -1 to skip it
 */
export function paceFrame(p, dt, capFps) {
  if (!(dt > 0)) dt = 0;
  if (dt > 0) {
    // Refresh estimate: follow shorter intervals quickly, longer ones slowly, and ignore dropped frames.
    if (p.vsync <= 0) p.vsync = dt;
    else if (dt < p.vsync) p.vsync += (dt - p.vsync) * 0.5;
    else if (dt < p.vsync * 1.5) p.vsync += (dt - p.vsync) * 0.05;
    // the average of the intervals near the refresh (dropped frames and long gaps excluded)
    if (dt > p.vsync * 0.6 && dt < p.vsync * 1.6) p.mean = p.mean > 0 ? p.mean + (dt - p.mean) * 0.05 : dt;
  }
  p.elapsed += dt;
  if (!(capFps > 0)) {
    p.acc = 0;
    p.ticks = 0;
    const e = p.elapsed;
    p.elapsed = 0;
    return e;
  }
  const k = snapCount(p, capFps);
  if (k > 0) {
    // count refreshes: a callback after a dropped frame counts for the refreshes it spans
    const n = Math.round(dt / p.mean);
    p.ticks += n > 1 ? n : 1;
    p.acc = 0;
    if (p.ticks < k) return -1;
    p.ticks = 0;
    const e = p.elapsed;
    p.elapsed = 0;
    return e;
  }
  p.ticks = 0;
  const interval = 1 / capFps;
  const half = p.vsync * 0.5;
  p.acc += dt;
  if (p.acc < interval - half - 1e-6) return -1;
  p.acc -= interval;
  if (p.acc > half) p.acc = half;
  else if (p.acc < -half) p.acc = -half;
  const e = p.elapsed;
  p.elapsed = 0;
  return e;
}
