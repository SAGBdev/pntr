<script lang="ts">
	import '@fontsource-variable/atkinson-hyperlegible-next';
	import '@fontsource-variable/atkinson-hyperlegible-mono';
	import '../app.css';
	import { asset } from '$app/paths';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<title>pntr — Local PDF Search</title>
	<link rel="icon" type="image/png" sizes="192x192" href={asset('icon-192.png')} />
	<link rel="icon" type="image/svg+xml" sizes="any" href={favicon} />
	<link rel="apple-touch-icon" sizes="180x180" href={asset('apple-touch-icon.png')} />
	<link rel="manifest" href={asset('manifest.webmanifest')} />
</svelte:head>

{@render children()}
