<script lang="ts">
import DashboardPage from "@jessepomeroy/admin/pages/DashboardPage";
import { useQuery } from "convex-svelte";
import { api } from "$convex/api";
import { SITE_DOMAIN } from "$lib/config/site";

let { data } = $props();

let canReadInquiries = $derived(
	data.adminSession.status === "authorized" &&
		(!data.adminSession.enabledFeatures || data.adminSession.enabledFeatures.includes("inquiries")),
);
// A live read, so opening the dashboard does not wait for the server to count.
const newInquiries = useQuery(api.inquiries.countNew, () =>
	canReadInquiries ? { siteUrl: SITE_DOMAIN } : "skip",
);
let dashboardData = $derived({
	...data,
	// Undefined until it is known, and the dashboard then leaves its line out. A
	// getter, because a new data object makes the dashboard load everything again.
	get newInquiryCount() {
		return newInquiries.data;
	},
});
</script>

<DashboardPage data={dashboardData} />
