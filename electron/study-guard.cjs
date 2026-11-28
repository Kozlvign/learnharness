/**
 * Study-time desktop focus guard (fork feature, docs/study-time.md).
 *
 * Exposes minimal, read-only OS focus/idle/power signals and strictly silent
 * desktop notifications (`silent: true`) to trusted LearnHarness windows:
 *   - BrowserWindow focus/blur/minimize/restore
 *   - powerMonitor suspend/resume/lock-screen/unlock-screen + getSystemIdleTime()
 *   - silent Notification that focuses LearnHarness on click
 */

function cleanText(value, maxLen) {
	if (typeof value !== "string") return "";
	return value.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

function createStudyGuard({ ipcMain, BrowserWindow, Notification, powerMonitor, trustedAppWindows, trustedSender, getOrigin, log }) {
	let disposed = false;

	const isTrusted = (event) => {
		const win = BrowserWindow.fromWebContents(event.sender);
		return Boolean(win && trustedAppWindows.has(win) && trustedSender(event, getOrigin(), BrowserWindow));
	};

	const isWinDestroyed = (win) => !win || (typeof win.isDestroyed === "function" && win.isDestroyed());

	const sendToWindow = (win, payload) => {
		if (disposed || isWinDestroyed(win) || typeof win.webContents?.send !== "function") return;
		try {
			win.webContents.send("lh:study-guard:event", payload);
		} catch {
			/* window mid-teardown */
		}
	};

	const broadcast = (payload) => {
		if (disposed || typeof BrowserWindow?.getAllWindows !== "function") return;
		for (const win of BrowserWindow.getAllWindows()) {
			if (trustedAppWindows.has(win)) sendToWindow(win, payload);
		}
	};

	const powerHandlers = {
		suspend: () => broadcast({ type: "suspend", at: Date.now() }),
		resume: () => broadcast({ type: "resume", at: Date.now() }),
		"lock-screen": () => broadcast({ type: "lock", at: Date.now() }),
		"unlock-screen": () => broadcast({ type: "unlock", at: Date.now() }),
	};

	if (powerMonitor && typeof powerMonitor.on === "function") {
		for (const [event, handler] of Object.entries(powerHandlers)) {
			try {
				powerMonitor.on(event, handler);
			} catch (err) {
				log?.(`study-guard: could not listen to powerMonitor.${event}: ${err?.message ?? err}`);
			}
		}
	}

	if (ipcMain && typeof ipcMain.handle === "function") {
		ipcMain.handle("lh:study-guard:snapshot", (event) => {
			if (!isTrusted(event)) throw new Error("Untrusted desktop request.");
			const win = BrowserWindow.fromWebContents(event.sender);
			const focused = Boolean(
				win &&
					!isWinDestroyed(win) &&
					(typeof win.isFocused !== "function" || win.isFocused()) &&
					(typeof win.isMinimized !== "function" || !win.isMinimized()),
			);
			let systemIdleSeconds = 0;
			try {
				if (powerMonitor && typeof powerMonitor.getSystemIdleTime === "function") {
					const idle = powerMonitor.getSystemIdleTime();
					if (typeof idle === "number" && Number.isFinite(idle) && idle >= 0) systemIdleSeconds = idle;
				}
			} catch {
				/* ignore platform idle query failures */
			}
			return { focused, systemIdleSeconds };
		});

		ipcMain.handle("lh:study-guard:notify", (event, payload) => {
			if (!isTrusted(event)) throw new Error("Untrusted desktop request.");
			if (!Notification || typeof Notification.isSupported !== "function" || !Notification.isSupported()) return false;
			const title = cleanText(payload?.title, 120);
			const body = cleanText(payload?.body, 240);
			if (!title && !body) return false;
			const senderWin = BrowserWindow.fromWebContents(event.sender);
			try {
				// Always silent: respects auditory sensitivity; any optional tone is
				// controlled separately inside the renderer when explicitly enabled.
				const note = new Notification({
					title: title || "LearnHarness",
					body,
					silent: true,
				});
				note.on("click", () => {
					const target = senderWin && !isWinDestroyed(senderWin) ? senderWin : BrowserWindow.getAllWindows()[0];
					if (target && !isWinDestroyed(target)) {
						if (typeof target.isMinimized === "function" && target.isMinimized()) target.restore?.();
						target.show?.();
						target.focus?.();
					}
				});
				note.show();
				return true;
			} catch (err) {
				log?.(`study-guard: notification failed: ${err?.message ?? err}`);
				return false;
			}
		});
	}

	function attachWindow(win) {
		if (isWinDestroyed(win) || typeof win.on !== "function") return;
		win.on("focus", () => sendToWindow(win, { type: "focus", at: Date.now() }));
		win.on("blur", () => sendToWindow(win, { type: "blur", at: Date.now() }));
		win.on("minimize", () => sendToWindow(win, { type: "blur", at: Date.now() }));
		win.on("restore", () => {
			if (typeof win.isFocused !== "function" || win.isFocused()) sendToWindow(win, { type: "focus", at: Date.now() });
		});
	}

	function dispose() {
		disposed = true;
		if (powerMonitor && typeof powerMonitor.removeListener === "function") {
			for (const [event, handler] of Object.entries(powerHandlers)) {
				try {
					powerMonitor.removeListener(event, handler);
				} catch {
					/* ignore */
				}
			}
		}
	}

	return { attachWindow, dispose };
}

module.exports = { createStudyGuard };
