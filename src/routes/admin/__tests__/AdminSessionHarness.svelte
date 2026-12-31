<script lang="ts">
import type { TenantAdminServerSession } from "@jessepomeroy/admin";
import { type Snippet, untrack } from "svelte";
import Layout from "../+layout.svelte";

let { initialSession, initialToken, page }: { initialSession: TenantAdminServerSession; initialToken?: string; page?: Snippet } = $props();
let adminSession = $state(untrack(() => initialSession));
let confirmedLoginToken = $state(untrack(() => initialToken));
export function setServerSession(session: TenantAdminServerSession, token?: string) {
  adminSession = session;
  confirmedLoginToken = token;
}
</script>

<Layout data={{ adminSession, confirmedLoginToken, siteSettings: {
  artistName: null, siteTitle: null, tagline: null, logoUrl: null, socialLinks: [],
  seo: { description: null, ogImageUrl: null, keywords: [] },
} }}>
  <div data-protected-child>protected admin content</div>
  {@render page?.()}
</Layout>
