// The two navigation orders belong to this browser. The pane and the phone's Bots page share one, the rail has its own.
import { useEffect, useRef, useState, type DragEvent } from "react";
import type { House } from "../data/queries.ts";
import { signal } from "../state/ui.ts";
import { Avatar } from "./Avatar.tsx";
import { Icon } from "./Icon.tsx";

type Menu = "bots" | "places";
type Item = { id: string; name: string; ic?: string };
const changed = signal();
const orders = new Map<Menu, string[]>();
export function resetForTest() { orders.clear(); }

function read(menu: Menu): string[] {
	try {
		const ids = JSON.parse(localStorage.getItem("bots.order." + menu) || "[]");
		if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) return ids;
	} catch { /* missing storage or a damaged preference */ }
	return [];
}

function save(menu: Menu, ids: string[]) {
	orders.set(menu, ids);
	try {
		if (ids.length) localStorage.setItem("bots.order." + menu, JSON.stringify(ids));
		else localStorage.removeItem("bots.order." + menu);
	} catch { /* keep the order for this session */ }
	changed.bump();
}

export function useMenu<T extends Item>(menu: Menu, items: T[]) {
	changed.use();
	if (!orders.has(menu)) orders.set(menu, read(menu));
	const saved = orders.get(menu)!;
	// Only the live list supplies rows. New entries follow the saved ones in their usual order.
	const rank = new Map(saved.map((id, i) => [id, i]));
	const rows = saved.length ? [...items].sort((a, b) => (rank.get(a.id) ?? saved.length) - (rank.get(b.id) ?? saved.length)) : items;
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
	return { menu, rows, move, draggable, custom: saved.length > 0 };
}

export function useBotMenu(h: House) {
	const bots = h.personas.map((p) => ({ id: p.id, name: p.name || p.id, persona: p }));
	const broken = Object.keys(h.errors).filter((id) => !h.personas.some((p) => p.id === id));
	return useMenu("bots", [...bots, ...broken.map((id) => ({ id, name: id, persona: null }))]);
}

/** The same moves without dragging, for touch and the keyboard. */
export function Reorder({ menu, rows, move, custom, draggable }: ReturnType<typeof useMenu>) {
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
				<p className="muted">Drag a row or use the arrows. Changes stay in this browser.{menu === "places" && <span className="search-note"> Search stays at the top on phones.</span>}</p>
				<ol>
					{rows.map(({ id, name, ic }, i) => (
						<li key={id} {...draggable(id)}>
							{ic ? <Icon name={ic} /> : <Avatar id={id} size="sm" />}
							<span>{name}</span>
							{[-1, 1].map((step) => {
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
					<button className="btn" disabled={!custom} onClick={() => { save(menu, []); announce("Default order restored"); }}>Reset order</button>
					<button className="btn primary" onClick={() => dialog.current!.close()}>Done</button>
				</div>
			</dialog>}
		</>
	);
}
