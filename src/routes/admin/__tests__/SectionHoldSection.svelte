<script lang="ts">
import { useQuery } from "convex-svelte";
import { api } from "$convex/api";

// Stands in for an admin page: only the contracts section has a query to hold.
let { section }: { section: string } = $props();
const contracts = useQuery(api.contracts.listTemplates, () =>
	section === "contracts" ? { siteUrl: "site.example" } : "skip",
);
</script>

<p data-section={section}>{contracts.isLoading ? "loading" : JSON.stringify(contracts.data ?? null)}</p>
