<script lang="ts">
import type { TenantAdminServerSession } from "@jessepomeroy/admin";
import { untrack } from "svelte";
import Layout from "../+layout.svelte";
import SectionHoldSection from "./SectionHoldSection.svelte";

let { initialSession }: { initialSession: TenantAdminServerSession } = $props();
let adminSession = $state(untrack(() => initialSession));
let section = $state("contracts");

export function setServerSession(session: TenantAdminServerSession) {
	adminSession = session;
}
export function show(name: string) {
	section = name;
}
</script>

<Layout data={{ adminSession, siteSettings: {
	artistName: null, siteTitle: null, tagline: null, logoUrl: null, socialLinks: [],
	seo: { description: null, ogImageUrl: null, keywords: [] },
} }}>
	{#key section}
		<SectionHoldSection {section} />
	{/key}
</Layout>
