import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { isProviderKeyRefusal, providerKeyMissing } from "../src/core/settings.ts";
import { claudeCodeEnv } from "../src/agent/claude/environment.ts";

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lh-env-"));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

describe("provider-specific refusal copy & Claude Code environment hygiene", () => {
	it("uses sign-in wording for all subscription providers and API-key wording for BYOK providers", () => {
		for (const [provider, label] of [
			["antigravity", "Antigravity"],
			["claude", "Claude"],
			["chatgpt", "ChatGPT"],
			["github-copilot", "GitHub Copilot"],
			["xai", "Grok"],
		] as const) {
			const refusal = providerKeyMissing(provider, ["strong"]);
			assert.equal(refusal.error, `${label} is not connected. Sign in in Settings → Providers.`);
			assert.equal(isProviderKeyRefusal(refusal.error), true);
		}

		const byok = providerKeyMissing("openrouter", ["strong"]);
		assert.match(byok.error, /Settings → Providers/);
		assert.equal(isProviderKeyRefusal(byok.error), true);
	});

	it("claudeCodeEnv drops nonexistent/unreadable NODE_EXTRA_CA_CERTS and keeps readable ones", () => {
		const broken = path.join(scratch, "Usurio-missing-ca.pem");
		const envWithoutBroken = claudeCodeEnv({
			PATH: process.env.PATH,
			NODE_EXTRA_CA_CERTS: broken,
		});
		assert.equal(envWithoutBroken.NODE_EXTRA_CA_CERTS, undefined);

		const validCa = path.join(scratch, "valid-ca.pem");
		fs.writeFileSync(validCa, "-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----\n");
		const envWithValid = claudeCodeEnv({
			PATH: process.env.PATH,
			NODE_EXTRA_CA_CERTS: validCa,
		});
		assert.equal(envWithValid.NODE_EXTRA_CA_CERTS, validCa);
	});
});
