"use strict";

// Genery's Visual Techniques Library (https://genery.io/effects), in its own groups.

/** @typedef {{slug: string, name: string, groups: string[]}} Technique */

const GROUPS = Object.freeze([
  { id: "all", label: "All" },
  { id: "popular", label: "Popular" },
  { id: "camera", label: "Camera" },
  { id: "angle", label: "Angles" },
  { id: "frame", label: "Frame" },
  { id: "staging", label: "Staging" },
  { id: "time", label: "Time" },
  { id: "cuts", label: "Transitions" },
  { id: "look", label: "Effects" },
]);

// Kept in Genery's order; the Popular group is not alphabetical.
const POPULAR = Object.freeze([
  "slow-motion",
  "dolly-zoom",
  "whip-pan",
  "match-cut",
  "tracking-shot",
  "split-screen",
  "speed-ramp",
  "first-person-pov",
  "birds-eye",
  "fisheye",
  "bullet-time",
  "crash-zoom",
  "double-exposure",
  "timelapse",
  "snorricam",
  "jump-cut",
  "glitch",
  "seamless-transition",
]);

/** @type {readonly Technique[]} */
const TECHNIQUES = Object.freeze([
  { slug: "360-cam", name: "360 Cam", groups: ["camera"] },
  { slug: "altered-state", name: "Altered State", groups: ["look"] },
  { slug: "anthropo", name: "Anthropo", groups: ["staging", "look"] },
  { slug: "arc", name: "Arc", groups: ["camera"] },
  { slug: "birds-eye", name: "Bird's-eye", groups: ["angle"] },
  { slug: "bolt-cam", name: "Bolt Cam", groups: ["camera"] },
  { slug: "bullet-time", name: "Bullet Time", groups: ["time", "camera"] },
  { slug: "camera-roll", name: "Camera Roll", groups: ["camera"] },
  { slug: "collage", name: "Collage", groups: ["frame", "look"] },
  { slug: "color-shift", name: "Color Shift", groups: ["look"] },
  { slug: "conveyor", name: "Conveyor", groups: ["staging"] },
  { slug: "crash-zoom", name: "Crash Zoom", groups: ["camera"] },
  { slug: "cross-dissolve", name: "Cross Dissolve", groups: ["cuts"] },
  { slug: "cut-ins", name: "Cut-ins", groups: ["cuts"] },
  { slug: "datamosh", name: "Datamosh", groups: ["look"] },
  { slug: "dolly", name: "Dolly", groups: ["camera"] },
  { slug: "dolly-zoom", name: "Dolly Zoom", groups: ["camera", "angle"] },
  { slug: "double-dolly", name: "Double Dolly", groups: ["camera"] },
  { slug: "double-exposure", name: "Double Exposure", groups: ["frame", "look"] },
  { slug: "duplication", name: "Duplication", groups: ["look", "frame"] },
  { slug: "echo-print", name: "Echo Print", groups: ["look", "time"] },
  { slug: "fast-motion", name: "Fast Motion", groups: ["time"] },
  { slug: "first-person-pov", name: "First-person POV", groups: ["angle"] },
  { slug: "fisheye", name: "Fisheye", groups: ["angle"] },
  { slug: "fixed-cam", name: "Fixed Cam", groups: ["camera"] },
  { slug: "flash-cut", name: "Flash Cut", groups: ["cuts"] },
  { slug: "fourth-wall-break", name: "Fourth Wall Break", groups: ["angle", "staging"] },
  { slug: "fpv-drone", name: "FPV Drone", groups: ["camera"] },
  { slug: "freeze-frame", name: "Freeze Frame", groups: ["time"] },
  { slug: "glitch", name: "Glitch", groups: ["look"] },
  { slug: "inversion", name: "Inversion", groups: ["look"] },
  { slug: "jump-cut", name: "Jump Cut", groups: ["cuts"] },
  { slug: "kaleidoscope", name: "Kaleidoscope", groups: ["look"] },
  { slug: "lazy-susan", name: "Lazy Susan", groups: ["staging", "camera"] },
  { slug: "levitating", name: "Levitating", groups: ["staging", "look"] },
  { slug: "light-flash", name: "Light Flash", groups: ["cuts"] },
  { slug: "locked-on", name: "Locked-on", groups: ["camera"] },
  { slug: "low-frame-rate", name: "Low Frame Rate", groups: ["time"] },
  { slug: "magical-realism", name: "Magical Realism", groups: ["look"] },
  { slug: "masking", name: "Masking", groups: ["frame", "look"] },
  { slug: "match-cut", name: "Match Cut", groups: ["cuts"] },
  { slug: "match-motion", name: "Match Motion", groups: ["cuts"] },
  { slug: "match-split", name: "Match Split", groups: ["cuts", "frame"] },
  { slug: "mirror-shot", name: "Mirror Shot", groups: ["frame", "angle"] },
  { slug: "mixed-media", name: "Mixed Media", groups: ["look"] },
  { slug: "morphing", name: "Morphing", groups: ["look"] },
  { slug: "motion-blur", name: "Motion Blur", groups: ["time", "look"] },
  { slug: "object-portal", name: "Object Portal", groups: ["look", "staging"] },
  { slug: "object-pov", name: "Object POV", groups: ["angle"] },
  { slug: "pan", name: "Pan", groups: ["camera"] },
  { slug: "pass-through", name: "Pass Through", groups: ["camera", "staging"] },
  { slug: "photogrammetry", name: "Photogrammetry", groups: ["look"] },
  { slug: "photography", name: "Photography", groups: ["frame"] },
  { slug: "projections", name: "Projections", groups: ["staging"] },
  { slug: "quick-cuts", name: "Quick Cuts", groups: ["cuts"] },
  { slug: "rack-focus", name: "Rack Focus", groups: ["angle"] },
  { slug: "ratio-switch", name: "Ratio Switch", groups: ["frame"] },
  { slug: "reverse-motion", name: "Reverse Motion", groups: ["time"] },
  { slug: "scale-shift", name: "Scale Shift", groups: ["staging", "look"] },
  { slug: "screen-in-screen", name: "Screen In Screen", groups: ["frame"] },
  { slug: "screen-transition", name: "Screen Transition", groups: ["cuts"] },
  { slug: "seamless-transition", name: "Seamless Transition", groups: ["cuts"] },
  { slug: "set-transition", name: "Set Transition", groups: ["cuts", "staging"] },
  { slug: "shadow-box", name: "Shadow Box", groups: ["staging", "frame"] },
  { slug: "slit-scan", name: "Slit-scan", groups: ["look", "time"] },
  { slug: "slow-motion", name: "Slow Motion", groups: ["time"] },
  { slug: "snorricam", name: "Snorricam", groups: ["camera"] },
  { slug: "speed-ramp", name: "Speed Ramp", groups: ["time"] },
  { slug: "split-diopter", name: "Split Diopter", groups: ["angle"] },
  { slug: "split-screen", name: "Split Screen", groups: ["frame"] },
  { slug: "spotlight", name: "Spotlight", groups: ["staging"] },
  { slug: "step-print", name: "Step-print", groups: ["time"] },
  { slug: "stop-motion", name: "Stop Motion", groups: ["time", "staging"] },
  { slug: "strobe", name: "Strobe", groups: ["look", "time"] },
  { slug: "stutter", name: "Stutter", groups: ["time"] },
  { slug: "super-zoom", name: "Super Zoom", groups: ["camera"] },
  { slug: "tableau", name: "Tableau", groups: ["staging", "frame"] },
  { slug: "timelapse", name: "Timelapse", groups: ["time"] },
  { slug: "tracking-shot", name: "Tracking", groups: ["camera"] },
  { slug: "transitions", name: "Transitions", groups: ["cuts"] },
  { slug: "trucking", name: "Trucking", groups: ["camera"] },
  { slug: "void", name: "Void", groups: ["frame"] },
  { slug: "wandering-shot", name: "Wandering Shot", groups: ["camera"] },
  { slug: "whip-pan", name: "Whip Pan", groups: ["camera", "cuts"] },
  { slug: "whip-transition", name: "Whip Transition", groups: ["cuts", "camera"] },
  { slug: "wigglegram", name: "Wigglegram", groups: ["look"] },
  { slug: "wipe-transition", name: "Wipe Transition", groups: ["cuts"] },
  { slug: "worms-eye", name: "Worm's-eye", groups: ["angle"] },
  { slug: "x-ray", name: "X-ray", groups: ["look"] },
  { slug: "zoetrope", name: "Zoetrope", groups: ["staging"] },
  { slug: "zoom", name: "Zoom", groups: ["camera", "angle"] },
]);

const BY_SLUG = new Map(TECHNIQUES.map((technique) => [technique.slug, technique]));

/** @param {string} [group] @param {string} [filter] @returns {Technique[]} */
function listTechniques(group = "all", filter = "") {
  const words = filter.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const list = group === "popular"
    ? POPULAR.map((slug) => BY_SLUG.get(slug))
    : TECHNIQUES.filter((technique) => group === "all" || technique.groups.includes(group));
  return list.filter((technique) => {
    const text = `${technique.name} ${technique.slug}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** @param {string} slug */
function techniqueName(slug) {
  return BY_SLUG.get(slug)?.name || "";
}

module.exports = { GROUPS, TECHNIQUES, listTechniques, techniqueName };
