/** Optional pronunciation through the browser's own speech engine; nothing leaves the device. */

export function canSpeak(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof window.SpeechSynthesisUtterance === "function"
    );
  } catch {
    return false;
  }
}

/** Prefers a British voice, then any English voice, then the browser default. */
export function pickEnglishVoice(
  voices: readonly Pick<SpeechSynthesisVoice, "lang">[]
): number {
  const normalised = voices.map(voice =>
    voice.lang.replace("_", "-").toLowerCase()
  );
  const british = normalised.findIndex(lang => lang === "en-gb");
  if (british >= 0) return british;
  return normalised.findIndex(lang => lang.startsWith("en"));
}

/** Speaks one word or phrase; returns false when the browser cannot. */
export function speakWord(text: string): boolean {
  if (!canSpeak()) return false;
  try {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new window.SpeechSynthesisUtterance(text);
    utterance.lang = "en-GB";
    utterance.rate = 0.9;
    const voices = synth.getVoices();
    const index = pickEnglishVoice(voices);
    if (index >= 0) utterance.voice = voices[index];
    synth.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  try {
    if (canSpeak()) window.speechSynthesis.cancel();
  } catch {
    // Nothing to stop.
  }
}
