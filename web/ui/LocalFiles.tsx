// Owner controls for local file grants in Settings and on each persona’s Tools tab.
import { useEffect, useState } from "react";
import { api, who } from "../lib/index.ts";
import { useEditing } from "../state/ui.ts";
import { Card, Row, Sub } from "./Card.tsx";

type Grant = { id: string; persona: string | null; path: string };
const endpoint = "/api/local-files";

/** Settings can revoke any grant. Setup can revoke only this persona's own grants. */
export function LocalFiles({ persona }: { persona: string | null }) {
	const [grants, setGrants] = useState<Grant[]>();
	const [path, setPath] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	useEditing(!!path || busy);
	useEffect(() => {
		let gone = false;
		api(endpoint).then((data) => {
			if (!gone) setGrants(data.grants);
		}, (err) => {
			if (!gone) setError(err.message);
		});
		return () => { gone = true; };
	}, []);

	async function change(id?: string) {
		const body = id ? { action: "revoke", id } : { action: "grant", persona, path };
		setBusy(true);
		setError("");
		try {
			const data = await api(endpoint, { method: "POST", body: JSON.stringify(body) });
			setGrants(data.grants);
			if (!id) setPath("");
		} catch (err) {
			setError((err as Error).message);
		} finally {
			setBusy(false);
		}
	}

	const visible = grants?.filter((g) => persona === null || g.persona === null || g.persona === persona);
	return (
		<Card title="Local files" aside="Read only">
			{grants ? (
				<Row k={persona === null ? "All bots" : who(persona)}>
					{persona === null ? "Share a text file with every current and future bot, including Admin." : "Share a text file with " + who(persona) + " only."}
					<Sub>Access starts immediately. File contents can reach the model and stay in run history after you revoke access.</Sub>
					<form onSubmit={(e) => { e.preventDefault(); if (!busy && path.trim()) void change(); }}>
						<input className="app-in" aria-label="Local file path" placeholder="~/Documents/notes.txt" autoComplete="off" spellCheck={false} disabled={busy} value={path} onChange={(e) => setPath(e.target.value)} />
						<div className="actions">
							<button className="btn primary" disabled={busy || !path.trim()}>{persona === null ? "Grant to all bots" : "Grant to " + who(persona)}</button>
						</div>
					</form>
				</Row>
			) : null}
			{error ? <Row k="Local files"><span role="alert" className="tone-accent">{error}</span></Row> : null}
			{visible?.map((g) => (
				<Row key={g.id} k={g.persona === null ? "All bots" : who(g.persona)}>
					<span className="mono">{g.path}</span>
					<span className="acts">
						{persona !== null && g.persona === null
							? <a className="link" href="#/settings/system">Manage in Settings</a>
							: <button className="link" disabled={busy} onClick={() => void change(g.id)}>Revoke</button>}
					</span>
				</Row>
			))}
		</Card>
	);
}
