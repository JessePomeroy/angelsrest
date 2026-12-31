<script lang="ts">
import type { SubmitFunction } from "@sveltejs/kit";
import { setupConvex } from "convex-svelte";
import { onMount } from "svelte";
import { enhance } from "$app/forms";
import { PUBLIC_CONVEX_URL } from "$env/static/public";
import PrivateCapabilityHead from "$lib/components/PrivateCapabilityHead.svelte";
import DeliveryGallery from "./DeliveryGallery.svelte";
import type { GalleryPlace } from "./galleryPlace";
import type { PageProps, Snapshot } from "./$types";

let { data, form }: Pick<PageProps, "data" | "form"> = $props();
setupConvex(PUBLIC_CONVEX_URL);
// A refreshed snapshot retains active downloads; a new capability disposes them.
const capability = $derived(JSON.stringify([data.gallery._id, data.token, data.accessGrant, data.workerUrl]));

let gallery = $state<ReturnType<typeof DeliveryGallery>>();
/** Back, a reload, or a tab the phone had dropped returns to the same photo, view and selection. */
export const snapshot: Snapshot<GalleryPlace | null> = {
	capture: () => gallery?.capture() ?? null,
	restore: (place) => {
		if (place) void gallery?.restore(place);
	},
};

// Private pages send no referrer, so browsers mark a plain form post as coming from
// nowhere and SvelteKit refuses it. Only the scripted post works: hold the button for it.
let ready = $state(false);
let opening = $state(false);
let unanswered = $state(false);
onMount(() => { ready = true; });

const unlock: SubmitFunction = ({ cancel }) => {
	if (opening) return cancel();
	opening = true;
	unanswered = false;
	return async ({ result, update }) => {
		// A dropped connection keeps the form; the default would replace the page. A refused
		// post has none of these types, and the default would say nothing.
		if (["redirect", "failure", "success"].includes(result.type)) await update({ reset: false });
		else unanswered = true;
		opening = false;
	};
};
const problem = $derived(
	unanswered ? "We couldn't check the password. Please try again." : form?.message,
);
</script>

<PrivateCapabilityHead title="{data.gallery.name} | Gallery" />

{#if data.requiresPassword}
	<section class="password-gate" aria-labelledby="gallery-password-title">
		<h1 id="gallery-password-title">{data.gallery.name}</h1>
		<p>This gallery is password protected.</p>
		<form method="POST" action="?/unlock" aria-busy={opening} use:enhance={unlock}>
			<label for="gallery-password">gallery password</label>
			<input id="gallery-password" name="password" type="password" autocomplete="current-password" required />
			{#if problem && !opening}<p class="password-error" role="alert">{problem}</p>{/if}
			<button type="submit" disabled={!ready}>{opening ? "opening…" : "open gallery"}</button>
		</form>
	</section>
{:else}
	{#key capability}
		<DeliveryGallery bind:this={gallery} {data} />
	{/key}
{/if}

<style>
	.password-gate {
		max-width: 420px;
		margin: 12vh auto 0;
		padding: 32px 24px;
		font-family: "Synonym", system-ui, sans-serif;
	}
	.password-gate form { display: flex; flex-direction: column; gap: 10px; margin-top: 24px; }
	.password-gate label { font-size: 0.82rem; opacity: 0.7; }
	.password-gate input, .password-gate button {
		padding: 10px 12px;
		border: 1px solid currentColor;
		border-radius: 6px;
		background: transparent;
		color: inherit;
		font: inherit;
	}
	.password-gate button { cursor: pointer; }
	.password-error { margin: 0; color: #ff8d8d; font-size: 0.82rem; }

</style>
