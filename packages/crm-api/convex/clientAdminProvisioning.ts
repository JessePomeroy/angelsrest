import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { provisionClientAdmin } from "./helpers/provisionClientAdmin";

/**
 * Runs inside `platform.createClientWithAdmin`'s transaction, after that mutation
 * has authorized the operator. It has its own module because provisioning needs
 * all of Better Auth, which every other `platform.*` call would otherwise load.
 */
export const provision = internalMutation({
	args: { name: v.string(), email: v.string(), passwordHash: v.string() },
	returns: v.object({ tokenIdentifier: v.string(), passwordCreated: v.boolean() }),
	handler: async (ctx, args): Promise<{ tokenIdentifier: string; passwordCreated: boolean }> =>
		await provisionClientAdmin(ctx, args),
});
