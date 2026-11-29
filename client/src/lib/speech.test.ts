import { afterEach, describe, expect, it, vi } from "vitest";
import { canSpeak, pickEnglishVoice, speakWord, stopSpeaking } from "./speech";

afterEach(() => vi.unstubAllGlobals());

describe("Listen", () => {
  it("prefers a British voice, then any English voice", () => {
    expect(pickEnglishVoice([{ lang: "fr-FR" }, { lang: "en-US" }, { lang: "en_GB" }])).toBe(2);
    expect(pickEnglishVoice([{ lang: "zh-HK" }, { lang: "en-AU" }])).toBe(1);
    expect(pickEnglishVoice([{ lang: "zh-HK" }])).toBe(-1);
  });

  it("does nothing where the browser cannot speak", () => {
    vi.stubGlobal("window", {});
    expect(canSpeak()).toBe(false);
    expect(speakWord("abrupt")).toBe(false);
    expect(() => stopSpeaking()).not.toThrow();
  });

  it("speaks one word slowly in British English, cancelling any earlier word", () => {
    const spoken: { text: string; lang: string; rate: number; voice?: unknown }[] = [];
    const voices = [{ lang: "en-US" }, { lang: "en-GB", name: "Daniel" }];
    const synth = {
      cancel: vi.fn(),
      getVoices: () => voices,
      speak: (utterance: (typeof spoken)[number]) => spoken.push(utterance),
    };
    class Utterance {
      lang = "";
      rate = 1;
      voice?: unknown;
      constructor(public text: string) {}
    }
    vi.stubGlobal("window", { speechSynthesis: synth, SpeechSynthesisUtterance: Utterance });
    expect(canSpeak()).toBe(true);
    expect(speakWord("artificial intelligence")).toBe(true);
    expect(synth.cancel).toHaveBeenCalledTimes(1);
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatchObject({
      text: "artificial intelligence",
      lang: "en-GB",
      rate: 0.9,
      voice: voices[1],
    });
    stopSpeaking();
    expect(synth.cancel).toHaveBeenCalledTimes(2);
  });
});
