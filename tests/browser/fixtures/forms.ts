import type { ActionResult, SubmitFunction } from "@sveltejs/kit";

// The real helpers need SvelteKit's client. Fixture replies carry plain data.
export const deserialize = (reply: string) => JSON.parse(reply);

let apply: (result: ActionResult) => void = () => {};
export function onFormResult(handler: typeof apply) {
	apply = handler;
}

/** Posts the form as SvelteKit's helper does; the harness applies the reply. */
export function enhance(form: HTMLFormElement, submit: SubmitFunction) {
	const handle = async (event: SubmitEvent) => {
		event.preventDefault();
		const action = new URL(form.action);
		const formData = new FormData(form);
		let cancelled = false;
		const answer = await submit({
			action,
			formData,
			formElement: form,
			submitter: event.submitter,
			controller: new AbortController(),
			cancel: () => { cancelled = true; },
		});
		if (cancelled || !answer) return;
		const result: ActionResult = await fetch(action, { method: "POST", body: formData })
			.then((reply) => reply.json())
			.catch((error) => ({ type: "error", error }));
		await answer({ action, formData, formElement: form, result, update: async () => apply(result) });
	};
	form.addEventListener("submit", handle);
	return { destroy: () => form.removeEventListener("submit", handle) };
}
