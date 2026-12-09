import assert from "node:assert/strict";
import test from "node:test";
import { projectSnapshotSchema } from "./project-state";

test("loads saved projects while dropping removed animation settings", () => {
  const result = projectSnapshotSchema.safeParse({
    sourceName: "clip.mp4",
    isAudio: false,
    segments: [{ id: "hidden", start: 0, end: 1, text: "Hello", hidden: true }],
    style: {
      fontFamily: "inter",
      fontSize: 24,
      textColor: "#FFFFFF",
      bgColor: "#000000",
      bgOpacity: 0,
      position: "bottom",
      bold: false,
      italic: false,
      uppercase: false,
      letterSpacing: 0,
      animation: "pop",
      animationSpeed: 1,
      posX: 0,
      posY: 0,
    },
    brolls: [],
    aspectRatio: 16 / 9,
    wordsPerCaption: 5,
    autoEmojiEnabled: false,
    motionGraphics: [{
      id: "legacy-motion",
      type: "keyword-highlight",
      preset: "minimal-underline",
      start: 0,
      end: 1,
      text: "legacy",
      position: "bottom-center",
      accentColor: "#FFFFFF",
    }],
    motionIntensity: "dynamic",
    motionSource: "ai",
  });

  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal("animation" in result.data.style, false);
  assert.equal("animationSpeed" in result.data.style, false);
  assert.equal("motionGraphics" in result.data, false);
  assert.equal("motionIntensity" in result.data, false);
  assert.equal("motionSource" in result.data, false);
  assert.equal("noiseReductionEnabled" in result.data, false);
  assert.equal("originalSourceKey" in result.data, false);
  assert.equal(result.data.segments[0].hidden, true);
});

test("preserves noise-reduction preferences, original video keys, and editorial lockup style", () => {
  const result = projectSnapshotSchema.safeParse({
    sourceName: "clip.mp4",
    isAudio: false,
    segments: [],
    style: {
      fontFamily: "inter",
      fontSize: 24,
      textColor: "#FFFFFF",
      bgColor: "#000000",
      bgOpacity: 0,
      position: "bottom",
      bold: false,
      italic: false,
      uppercase: false,
      letterSpacing: 0,
      layoutMode: "emphasis-stack",
      emphasisFontFamily: "instrument-serif",
      emphasisFontStyle: "italic",
      emphasisFontWeight: 400,
      emphasisScale: 2.8,
      emphasisLetterSpacing: -0.04,
      stackOverlap: 0.18,
      hyperStyleId: "editorial-lockup",
      posX: 0,
      posY: 0,
    },
    brolls: [],
    aspectRatio: 16 / 9,
    wordsPerCaption: 5,
    autoEmojiEnabled: false,
    noiseReductionEnabled: false,
    originalSourceKey: "users/user/source/original.mp4",
  });

  assert.equal(result.success, true);
  if (!result.success) return;
  assert.equal(result.data.noiseReductionEnabled, false);
  assert.equal(result.data.originalSourceKey, "users/user/source/original.mp4");
  assert.equal(result.data.style.hyperStyleId, "editorial-lockup");
  assert.equal(result.data.style.layoutMode, "emphasis-stack");
  assert.equal(result.data.style.emphasisFontFamily, "instrument-serif");
  assert.equal(result.data.style.emphasisFontStyle, "italic");
  assert.equal(result.data.style.emphasisFontWeight, 400);
  assert.equal(result.data.style.emphasisScale, 2.8);
  assert.equal(result.data.style.emphasisLetterSpacing, -0.04);
  assert.equal(result.data.style.stackOverlap, 0.18);
});

test("accepts every added premium caption preset in saved projects", () => {
  const snapshot = {
    sourceName: "clip.mp4",
    isAudio: false,
    segments: [],
    style: {
      fontFamily: "inter",
      fontSize: 24,
      textColor: "#FFFFFF",
      bgColor: "#000000",
      bgOpacity: 0,
      position: "bottom",
      bold: false,
      italic: false,
      uppercase: false,
      letterSpacing: 0,
      posX: 0,
      posY: 0,
    },
    brolls: [],
    aspectRatio: 16 / 9,
    wordsPerCaption: 5,
    autoEmojiEnabled: false,
  };
  const presetIds = [
    "serif-whisper",
    "film-title",
    "gold-luxe",
    "soft-glass-light",
    "golden-underline",
  ] as const;

  for (const hyperStyleId of presetIds) {
    const result = projectSnapshotSchema.safeParse({
      ...snapshot,
      style: { ...snapshot.style, hyperStyleId },
    });

    assert.equal(result.success, true, `${hyperStyleId} should be accepted`);
    if (result.success) assert.equal(result.data.style.hyperStyleId, hyperStyleId);
  }
});
