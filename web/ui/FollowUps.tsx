// The same preference on Settings and Setup. An override can follow later changes to the house default again.
import { useState } from "react";
import { QK, queryClient } from "../data/cache.ts";
import { usePersonas, type Personas } from "../data/queries.ts";
import { api } from "../lib/net.ts";
import { Card, Row, Sub } from "./Card.tsx";

export function FollowUps({ persona }: { persona?: string }) {
	const { messageModes } = usePersonas();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const fallback = messageModes?.default ?? "steer";
	const value = persona ? (messageModes && Object.hasOwn(messageModes.overrides, persona) ? messageModes.overrides[persona] : "") : fallback;
	const steering = (value || fallback) === "steer";
	const save = async (mode: string) => {
		setSaving(true);
		setError("");
		try {
			const updated = await api("/api/messages/default", { method: "POST", body: JSON.stringify({ persona, mode: mode || null }) });
			queryClient.setQueryData<Personas>(QK.personas, (p) => p && { ...p, messageModes: updated });
		} catch (err) {
			setError((err as Error).message);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Card title="Follow-up messages" aside={saving ? "Saving…" : "Saves immediately"}>
			<Row k={persona ? "When this bot is busy" : "When a bot is busy"}>
				<select className="app-in" aria-label="Follow-up mode" value={value} disabled={saving} onChange={(e) => void save(e.target.value)}>
					{persona ? <option value="">Use global default ({fallback === "queue" ? "Queue" : "Steer"})</option> : null}
					<option value="steer">Steer</option>
					<option value="queue">Queue</option>
				</select>
				<Sub>Steer adds your message to the current run. Queue waits for the next run.</Sub>
				<Sub>Enter {steering ? "steers" : "queues"}. ⌘+Enter {steering ? "queues" : "steers"} just this message.</Sub>
				{error ? <div className="error-line" role="alert">{error}</div> : null}
			</Row>
		</Card>
	);
}
