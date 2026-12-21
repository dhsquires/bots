// The Devices card's routes (Settings, General; src/devices.ts): the browsers let in with a token of their own, a link for one more, Revoke and
// Sign out everywhere. web.ts checks the Host and the bearer token before a request reaches here. Making a link, removing another device and
// signing everything out need the owner's own device (fromOwnerDevice), as every Settings change does; a device may always remove itself.
import type http from "node:http";
import type { Config } from "./config.ts";
import { Devices, linkOrigins, type Device } from "./devices.ts";
import { bearerOf, ctEq, fromOwnerDevice, json, jsonOf, type Res } from "./web-http.ts";

export type DevicesHost = { log: (line: string) => void };

export function deviceRoutes(o: {
	config: Config;
	devices: Devices;
	/** This computer's token, as it is now. */
	main: () => string;
	/** Makes a new token for this computer (the file and this process) and answers it. */
	rotate: () => string;
	/** One device was removed, or every browser signed out: what it held open or turned on goes. */
	dropped: (device: string | "all") => void;
}) {
	const { config, devices } = o;
	const headers = { "cache-control": "no-store" };
	const elsewhere = `Devices are let in and removed from the computer bots runs on, or from your own devices through Tailscale Serve. Open http://127.0.0.1:${config.port}/#/settings there.`;

	/** Answers a route under /api/devices, or says it is not one. `device` is the one the request's token is, when it is a device's. */
	async function handle(r: DevicesHost, req: http.IncomingMessage, res: Res, method: string, route: string, device: Device | undefined): Promise<boolean> {
		const reply = (status: number, body: unknown) => (json(res, status, body, headers), true);
		const own = fromOwnerDevice(config, req);
		if (method === "GET" && route === "/api/devices") {
			return reply(200, { devices: devices.list(), current: device?.id ?? null, can: own, where: `http://127.0.0.1:${config.port}/#/settings`, origins: linkOrigins(config.allowedHosts, config.port, req.headers.host) });
		}
		if (method !== "POST") return false;
		const revoke = /^\/api\/devices\/([a-f0-9]{12})\/revoke$/.exec(route);
		if (route !== "/api/devices/link" && route !== "/api/devices/signout" && !revoke) return false;
		const got = await jsonOf(req, { max: 1024, ms: 10_000, type: true, object: true });
		if (!got.ok) return reply(got.status, { error: got.error });
		const body = got.value as Record<string, unknown>;
		if (revoke) {
			if (!own && revoke[1] !== device?.id) return reply(403, { error: elsewhere });
			if (!devices.revoke(revoke[1])) return reply(404, { error: "That device is not let in any more. Look at the page again." });
			o.dropped(revoke[1]);
			r.log(`INFO devices: ${revoke[1]} was removed${revoke[1] === device?.id ? " by itself" : ""}`);
			return reply(200, { removed: true, self: revoke[1] === device?.id });
		}
		if (!own) return reply(403, { error: elsewhere });
		if (route === "/api/devices/link") {
			const made = devices.link(typeof body.name === "string" ? body.name : "");
			if ("error" in made) return reply(made.status, { error: made.error });
			r.log("INFO devices: a link for a new device was made");
			return reply(200, { ...made, links: linkOrigins(config.allowedHosts, config.port, req.headers.host).map((origin) => ({ origin, url: `${origin}/#/signin/${made.code}` })) });
		}
		if (body.confirm !== true) return reply(200, { needs_confirm: true, error: "Every browser is signed out, this one too unless it is on this computer, and each device must be let in again. Notifications are turned off everywhere." });
		// The browser that asked keeps working only when it held this computer's token: it is handed the new one. A device is signed out with the rest.
		const held = ctEq(bearerOf(req), o.main());
		const n = devices.revokeAll();
		const token = o.rotate();
		o.dropped("all");
		r.log(`INFO devices: signed out everywhere (${n} device${n === 1 ? "" : "s"} removed, a new token for this computer)`);
		return reply(200, { signed_out: true, devices: n, ...(held ? { token } : {}) });
	}
	return { handle };
}
