<script lang="ts">
import type { TenantAdminServerSession } from "@jessepomeroy/admin";
import { type Snippet, untrack } from "svelte";
import Layout from "../+layout.svelte";

let { initialSession, page }: { initialSession: TenantAdminServerSession; page?: Snippet } = $props();
let adminSession = $state(untrack(() => initialSession));
export function setServerSession(session: TenantAdminServerSession) {
  adminSession = session;
}
</script>

<Layout data={{ adminSession, siteSettings: {
  artistName: null, siteTitle: null, tagline: null, logoUrl: null, socialLinks: [],
  seo: { description: null, ogImageUrl: null, keywords: [] },
} }}>
  <div data-protected-child>protected admin content</div>
  {@render page?.()}
</Layout>
