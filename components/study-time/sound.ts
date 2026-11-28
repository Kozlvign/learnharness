"use client";
/**
 * Optional gentle, low-frequency audio cue (fork feature, docs/study-time.md).
 * Strictly opt-in (off by default): uses a warm low sine interval with slow
 * envelope attack/release and low gain to avoid sharp or high-pitched sounds.
 */

export function playGentleStudyTone(): void {
	if (typeof window === "undefined") return;
	const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!AudioCtx) return;
	try {
		const ctx = new AudioCtx();
		const now = ctx.currentTime;
		const master = ctx.createGain();
		master.gain.setValueAtTime(0.0001, now);
		master.gain.linearRampToValueAtTime(0.055, now + 0.09);
		master.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);
		master.connect(ctx.destination);

		// Low, warm fifth (A3 = 220 Hz → E4 = 329.6 Hz), no high harmonics.
		const osc1 = ctx.createOscillator();
		osc1.type = "sine";
		osc1.frequency.setValueAtTime(220, now);
		osc1.connect(master);
		osc1.start(now);
		osc1.stop(now + 0.35);

		const osc2 = ctx.createOscillator();
		osc2.type = "sine";
		osc2.frequency.setValueAtTime(329.63, now + 0.14);
		osc2.connect(master);
		osc2.start(now + 0.14);
		osc2.stop(now + 0.68);

		setTimeout(() => {
			void ctx.close().catch(() => undefined);
		}, 800);
	} catch {
		/* audio unavailable or autoplay blocked */
	}
}
