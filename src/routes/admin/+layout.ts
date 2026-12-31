import { browser } from "$app/environment";
import { connectAdminConvexEarly } from "$lib/adminConvexConnection";

export const ssr = false;

// Here and not in `load`, which waits for the server's answer first.
if (browser) connectAdminConvexEarly();
