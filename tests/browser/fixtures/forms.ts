// The real helper needs SvelteKit's client. Fixture replies carry plain data.
export const deserialize = (reply: string) => JSON.parse(reply);
