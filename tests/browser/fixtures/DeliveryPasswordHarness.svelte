<script lang="ts">
import type { ComponentProps } from "svelte";
import DeliveryPage from "../../../src/routes/delivery/[token]/+page.svelte";
import { deliveryData } from "./data";
import { onFormResult } from "./forms";

type Props = ComponentProps<typeof DeliveryPage>;
let form = $state<Props["form"]>(null);
let open = $state(false);
const data = $derived<Props["data"]>(
	open ? deliveryData : { ...deliveryData, requiresPassword: true, images: [] },
);
onFormResult((result) => {
	if (result.type === "redirect") open = true;
	if (result.type === "failure") form = { message: String(result.data?.message) };
});
</script>

<DeliveryPage {data} {form} />
