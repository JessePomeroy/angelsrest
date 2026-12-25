import { ConvexHttpClient, type HttpMutationOptions } from "convex/browser";
import type {
	ArgsAndOptions,
	FunctionReference,
	FunctionReference_future,
	FunctionReturnType,
} from "convex/server";
import { getConvexUrl } from "$lib/server/runtimeConfig";

/**
 * `ConvexHttpClient` sends its mutations one at a time, in call order. On a
 * client shared by a whole server process, that makes unrelated requests wait
 * for each other, and one stalled call blocks every later one. The shared
 * client therefore always skips that queue.
 *
 * Mutations started together have no order: await the first one when the
 * second depends on it.
 */
class SharedConvexClient extends ConvexHttpClient {
	override mutation<
		Mutation extends FunctionReference<"mutation"> | FunctionReference_future<"mutation">,
	>(
		mutation: Mutation,
		...[args, options]: ArgsAndOptions<Mutation, HttpMutationOptions>
	): Promise<FunctionReturnType<Mutation>> {
		const unqueued = [args, { ...options, skipQueue: true }];
		return super.mutation(mutation, ...(unqueued as ArgsAndOptions<Mutation, HttpMutationOptions>));
	}
}

let _client: ConvexHttpClient | null = null;

export function getConvex(): ConvexHttpClient {
	if (!_client) {
		_client = new SharedConvexClient(getConvexUrl());
	}
	return _client;
}

/**
 * Create an authenticated client for exactly one server request.
 * `setAuth` mutates the client, so authenticated callers must never use the
 * process-wide unauthenticated singleton above.
 */
export function createAuthenticatedConvexClient(token: string): ConvexHttpClient {
	const client = new ConvexHttpClient(getConvexUrl());
	client.setAuth(token);
	return client;
}
