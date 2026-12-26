<script lang="ts">
import AdminLayout from "@jessepomeroy/admin/components/AdminLayout";
import { setConvexClientContext, useConvexClient } from "convex-svelte";
import { type ComponentProps, onDestroy } from "svelte";
import { afterNavigate, onNavigate } from "$app/navigation";
import { holdSectionQueries } from "$lib/adminSectionQueries";
import { authClient } from "$lib/auth/client";

let { data, children }: ComponentProps<typeof AdminLayout> = $props();

// Better Auth briefly reports no session during navigation, which is not a change.
const session = authClient.useSession();
let account = $derived($session.data?.user.email ?? data.adminSession?.email);

// This component exists only while the session is authorized, so losing access,
// signing out and leaving the admin all end the hold through `onDestroy`.
let leavingSection = false;
try {
	const sections = holdSectionQueries(useConvexClient(), () => leavingSection);
	onDestroy(sections.end);
	onNavigate(({ from, to }) => {
		leavingSection = from?.route.id !== to?.route.id;
	});
	afterNavigate(() => {
		leavingSection = false;
	});
	$effect(() => {
		void account;
		return sections.releaseAll;
	});
	// Last, so that a failure above leaves the pages with the original client.
	setConvexClientContext(sections.client);
} catch {
	// Sections load their data on every visit.
}
</script>

<AdminLayout {data}>
	{@render children()}
</AdminLayout>
