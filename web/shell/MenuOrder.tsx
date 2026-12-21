// The house shares both orders across devices. The pane and the phone's Bots page share one, the rail has its own.
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Time } from "../ui/Time.tsx";
import { useMenuOrder, type House } from "../data/queries.ts";
import { writeMenuOrder, type Menu, type MenuOrder } from "../data/menu-order.ts";
import { QK, queryClient, soon } from "../data/server.ts";
import { signal } from "../state/ui.ts";
import { Avatar } from "./Avatar.tsx";
import { Icon } from "./Icon.tsx";

type Item = { id: string; name: string; ic?: string };
const changed = signal();
const pending = new Map<Menu, string[]>();
const failed = new Set<Menu>();
type Sort = "manual" | "balanced" | "recent" | "volume";
const sorts = new Map<Menu, Sort>();
export function resetForTest() { pending.clear(); failed.clear(); sorts.clear(); }

// The automatic view is local. Switching modes never writes over another device’s manual order.
function readSort(menu: Menu): Sort {
	try {
		const mode = localStorage.getItem("bots.sort." + menu);
		if (mode === "balanced" || mode === "recent" || mode === "volume") return mode;
	} catch { /* storage unavailable */ }
	return "manual";
}

function saveSort(menu: Menu, mode: Sort) {
	sorts.set(menu, mode);
	try {
		if (mode === "manual") localStorage.removeItem("bots.sort." + menu);
		else localStorage.setItem("bots.sort." + menu, mode);
	} catch { /* keep this choice until reload */ }
	changed.bump();
}

// Show each move immediately. While one save is in flight, keep only the latest position for that menu.
async function save(menu: Menu, ids: string[]) {
	const busy = pending.has(menu);
	pending.set(menu, ids);
	failed.delete(menu);
	changed.bump();
	if (busy) return;
	while (pending.has(menu)) {
		const next = pending.get(menu)!;
		try {
			await writeMenuOrder(menu, next);
			queryClient.setQueryData<MenuOrder>(QK.menuOrder, (old) => ({ ...old, [menu]: next }));
		} catch {
			if (pending.get(menu) === next) failed.add(menu);
		}
		if (pending.get(menu) === next) pending.delete(menu);
	}
	changed.bump();
	// Reconcile with another device even if its event arrived before our last response.
	soon("menuOrder");
}

export function MenuOrderError() {
	changed.use();
	const { error } = useMenuOrder();
	if (!failed.size && !error) return null;
	return <div className="health order-error" role="alert">{failed.size ? "Could not save the menu order. Try again." : "Could not load the shared menu order."}</div>;
}

type Activity = { volume: number; recent: number; balanced: number };
type RecordEvent = (id: string, at: number) => void;

function activity(collect: (add: RecordEvent) => void) {
	const byId = new Map<string, Activity>();
	const now = Date.now();
	collect((id, at) => {
		if (!Number.isFinite(at)) return;
		const a = byId.get(id) ?? { volume: 0, recent: 0, balanced: 0 };
		a.volume++;
		a.recent = Math.max(a.recent, at);
		// Each event loses half its weight per day. Between events all weights fall at the same rate.
		a.balanced += 2 ** (Math.min(0, at - now) / 86_400_000);
		byId.set(id, a);
	});
	return byId;
}

function useMenu<T extends Item>(menu: Menu, items: T[], collect: (add: RecordEvent) => void) {
	changed.use();
	const order = useMenuOrder();
	const saved = pending.get(menu) ?? order.data[menu] ?? [];
	if (!sorts.has(menu)) sorts.set(menu, readSort(menu));
	const sort = sorts.get(menu)!;
	const stats = sort === "manual" ? null : activity(collect);
	const score = (id: string) => sort === "manual" ? 0 : stats?.get(id)?.[sort] ?? 0;
	// The manual order breaks ties. New entries follow saved ones in their usual order.
	const rank = new Map(saved.map((id, i) => [id, i]));
	const rows = stats || saved.length ? [...items].sort((a, b) => score(b.id) - score(a.id)
		|| (rank.get(a.id) ?? saved.length) - (rank.get(b.id) ?? saved.length)) : items;
	const drag = useRef<string | null>(null);
	const [target, setTarget] = useState<string | null>(null);
	function move(from: string, to: string) {
		const ids = rows.map((row) => row.id);
		const i = ids.indexOf(from), j = ids.indexOf(to);
		if (i < 0 || j < 0 || i === j) return;
		ids.splice(i, 1);
		ids.splice(j, 0, from);
		save(menu, ids);
	}
	function end() { drag.current = null; setTarget(null); }
	function draggable(id: string) {
		if (stats) return { draggable: false };
		return {
			draggable: true,
			"data-drop": target === id ? "" : undefined,
			onDragStart(e: DragEvent) {
				drag.current = id;
				e.dataTransfer.effectAllowed = "move";
				e.dataTransfer.setData("text/plain", id);
			},
			onDragOver(e: DragEvent) {
				if (!drag.current || drag.current === id) return;
				e.preventDefault();
				setTarget(id);
			},
			onDragLeave() { setTarget((old) => old === id ? null : old); },
			onDragEnd: end,
			onDrop(e: DragEvent) {
				e.preventDefault();
				if (drag.current) move(drag.current, id);
				end();
			},
		};
	}
	return {
		menu, rows, move, draggable, stats, sort, custom: saved.length > 0 || !!stats,
		error: failed.has(menu) ? "Could not save the order. Try again." : order.error ? "Could not load the shared order." : "",
		setSort: (mode: Sort) => saveSort(menu, mode),
		reset: () => stats ? saveSort(menu, "manual") : save(menu, []),
	};
}

export function useBotMenu(h: House) {
	const bots = h.personas.map((p) => ({ id: p.id, name: p.name || p.id, persona: p }));
	const broken = Object.keys(h.errors).filter((id) => !h.personas.some((p) => p.id === id));
	return useMenu("bots", [...bots, ...broken.map((id) => ({ id, name: id, persona: null }))], (add) => {
		for (const m of h.messages) {
			const at = Date.parse(m.created);
			const from = m.from === "bots" && m.about ? m.about : m.from;
			add(from, at);
			if (m.to !== from) add(m.to, at);
		}
		for (const run of h.runs) add(run.persona, Date.parse(run.started));
	});
}

type Visit = { id: string; at: number };
const visitsKey = "bots.visits";
const visitLimit = 100;
function readVisits(): Visit[] {
	try {
		const visits = JSON.parse(localStorage.getItem(visitsKey) || "[]");
		const now = Date.now();
		if (Array.isArray(visits)) return visits.slice(-visitLimit).filter((v) =>
			typeof v?.id === "string" && Number.isSafeInteger(v.at) && v.at > 0 && v.at <= now);
	} catch { /* no history */ }
	return [];
}

// Count entries into a place, including via Back or a deep link. A redraw or a move within a place is not another visit.
export function usePlaceMenu<T extends Item & { on: boolean }>(items: T[]) {
	const [visits, setVisits] = useState(readVisits);
	const places = useMenu("places", items, (add) => { for (const v of visits) add(v.id, v.at); });
	const active = places.stats && items.find((item) => item.on)?.id;
	const savedVisits = useRef(visits);
	useEffect(() => {
		if (!active) return;
		const visit = { id: active, at: Date.now() };
		setVisits((old) => [...old.slice(1 - visitLimit), visit]);
	}, [active]);
	useEffect(() => {
		try {
			if (visits === savedVisits.current) return;
			savedVisits.current = visits;
			if (visits.length) localStorage.setItem(visitsKey, JSON.stringify(visits));
			else localStorage.removeItem(visitsKey);
		} catch { /* keep visits for this session */ }
	}, [visits]);
	return { ...places, reset() { if (places.stats) setVisits([]); places.reset(); } };
}

/** The same moves without dragging, for touch and the keyboard. */
export function Reorder({ menu, rows, move, custom, draggable, stats, sort, setSort, reset, error }: ReturnType<typeof useMenu>) {
	const dialog = useRef<HTMLDialogElement>(null);
	const [open, setOpen] = useState(false);
	useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
	const [message, announce] = useState("");
	const title = menu === "bots" ? "Reorder bots" : "Reorder sidebar";
	if (!open && rows.length < 2 && !custom) return null;
	return (
		<>
			<button className="iconbtn reorder" title={title} aria-label={title} onClick={() => { announce(""); setOpen(true); }}>
				<Icon name="reorder" size={18} />
			</button>
			{open && <dialog onClose={() => setOpen(false)} className="dlg menu-order" ref={dialog} aria-label={title} onKeyDown={(e) => { if (e.key === "Escape") e.stopPropagation(); }}>
				<h2>{title}</h2>
				<label className="menu-sort">Sort by
					<select value={sort} onChange={(e) => { setSort(e.target.value as Sort); announce(""); }}>
						<option value="manual">Manual order</option>
						<option value="balanced">Volume and recency</option>
						<option value="recent">Most recent</option>
						<option value="volume">Most active</option>
					</select>
				</label>
				<p className="muted">
					{!stats ? "Drag a row or use the arrows. Manual changes sync across devices."
						: menu === "bots" ? "Sorts on this device by recent messages and today’s runs." : `Counts up to ${visitLimit} visits in this browser while automatic sorting is on.`}
					{sort === "balanced" && " Activity counts half as much after each day."}
					{menu === "places" && <span className="search-note"> Search stays at the top on phones.</span>}
				</p>
				{error && <p role="alert" className="error-line">{error}</p>}
				<ol>
					{rows.map(({ id, name, ic }, i) => (
						<li key={id} {...draggable(id)}>
							{ic ? <Icon name={ic} /> : <Avatar id={id} size="sm" />}
							<span>{name}</span>
							{stats ? <ActivitySummary value={stats.get(id)} /> : [-1, 1].map((step) => {
								const next = rows[i + step];
								return (
									<button key={step} className="iconbtn" aria-label={"Move " + name + (step < 0 ? " up" : " down")} aria-disabled={!next} onClick={(e) => {
										if (!next) return;
										move(id, next.id);
										e.currentTarget.focus();
										announce(name + ", position " + (i + step + 1) + " of " + rows.length);
									}}><Icon name="up" size={17} /></button>
								);
							})}
						</li>
					))}
				</ol>
				<span className="sr-only" role="status">{message}</span>
				<div className="actions">
					<button className="btn" disabled={!custom} onClick={() => { reset(); announce(stats ? "Shared order restored" : "Default order restored"); }}>{stats ? "Reset sorting" : "Reset order"}</button>
					<button className="btn primary" onClick={() => dialog.current!.close()}>Done</button>
				</div>
			</dialog>}
		</>
	);
}

function ActivitySummary({ value }: { value?: Activity }) {
	return <small className="muted">{value ? <>{value.volume} · <Time at={new Date(value.recent).toISOString()} /></> : "No activity"}</small>;
}
