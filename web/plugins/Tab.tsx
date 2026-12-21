// A plugin tab in Settings or a persona's Setup. Keep SDK state scoped to that page and persona.
import { DomHost } from "../shell/DomHost.tsx";
import { PluginViewBody } from "./View.tsx";
import { SdkPage, isSdkModule } from "./sdk.tsx";
import { appsTabSection, pageInfo, sdkModuleFor, type PluginPage } from "./host.ts";

export function PluginTab({ p, persona = null }: { p: PluginPage; persona?: string | null }) {
	if (p.query) return <PluginViewBody p={p} persona={persona} empty={<p className="muted">Nothing here right now.</p>} />;
	const mod = sdkModuleFor(p);
	if (isSdkModule(mod)) return <SdkPage key={JSON.stringify([p.plugin, p.id, persona])} mod={mod} info={pageInfo(p, persona)} />;
	return <DomHost nodes={[appsTabSection(p, persona)]} />;
}
