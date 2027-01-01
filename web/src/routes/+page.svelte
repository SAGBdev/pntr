<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import type { SearchHit, SearchMode } from '#lib';
	import EmptyState from '#lib/components/EmptyState.svelte';
	import HeaderBar from '#lib/components/HeaderBar.svelte';
	import HealthPanel from '#lib/components/HealthPanel.svelte';
	import ResultsPanel from '#lib/components/ResultsPanel.svelte';
	import SearchBar from '#lib/components/SearchBar.svelte';
	import SubjectFilter from '#lib/components/SubjectFilter.svelte';
	import { PntrSession, SEARCH_PLACEHOLDER } from '#lib/session.svelte.ts';

	const session = new PntrSession();

	onMount(() => {
		session.mount();
	});

	onDestroy(() => {
		session.destroy();
	});
</script>

<svelte:window onkeydown={(event: KeyboardEvent) => session.handleWindowKeydown(event)} />

<div class="app-shell">
	<HeaderBar
		appState={session.appState}
		semanticState={session.semanticState}
		folder={session.folder}
		parsedPointer={session.parsedPointer}
		savedFolder={session.savedFolder}
		supportsDirectoryPicker={session.supportsDirectoryPicker}
		canReloadFolder={session.canReloadFolder}
		isReopeningFolder={session.isReopeningFolder}
		isReloadingFolder={session.isReloadingFolder}
		isLoadingFolder={session.isLoadingFolder}
		folderError={session.folderError}
		uiNotice={session.uiNotice}
		theme={session.theme}
		updateAvailable={session.updateAvailable}
		indexCommand={session.indexCommand}
		commandCopied={session.commandCopied}
		bind:fileInputEl={session.fileInputEl}
		onOpenPicker={() => void session.handleDirectoryPicker()}
		onReopenSaved={() => void session.reopenSavedFolder(true)}
		onReloadFolder={() => void session.reloadActiveFolder()}
		onForgetSaved={() => void session.forgetSavedFolder()}
		onFileInputChange={(e: Event) => void session.handleFileInputChange(e)}
		onToggleTheme={() => session.toggleTheme()}
		onApplyUpdate={() => session.applyServiceWorkerUpdate()}
		onDismissNotice={() => session.dismissUiNotice()}
		onCopyCommand={() => void session.copyCommand()}
	/>

	<main
		class="app-main"
		data-state={session.appState}
		data-has-subjects={session.showSubjectRail ? 'true' : 'false'}
		data-model-mismatch={session.modelMismatch ? 'true' : undefined}
	>
		{#if session.appState !== 'loaded'}
			<EmptyState
				state={session.appState}
				folder={session.folder}
				savedFolder={session.savedFolder}
				supportsDirectoryPicker={session.supportsDirectoryPicker}
				isReopeningFolder={session.isReopeningFolder}
				isLoadingFolder={session.isLoadingFolder}
				folderLoadLabel={session.folderLoadLabel}
				reason={session.parsedPointer && 'reason' in session.parsedPointer
					? session.parsedPointer.reason
					: undefined}
				indexCommand={session.indexCommand}
				commandCopied={session.commandCopied}
				useLocalClone={session.useLocalClone}
				onOpenPicker={() => void session.handleDirectoryPicker()}
				onReopenSaved={() => void session.reopenSavedFolder(true)}
				onCopyCommand={() => void session.copyCommand()}
				onToggleLocalClone={() => session.toggleLocalClone()}
				onDropDataTransfer={(dt: DataTransfer | null) => session.handleFolderDrop(dt)}
			/>
		{:else if session.loadedIndex && session.folder}
			{#if session.showSubjectRail}
				<SubjectFilter
					subjects={session.subjectCounts}
					totalCount={session.totalFileCount}
					selectedSubject={session.selectedSubject}
					onSelectSubject={(subject: string | null) => session.setSubject(subject)}
				/>
			{/if}

			<SearchBar
				query={session.query}
				placeholder={SEARCH_PLACEHOLDER}
				selectedMode={session.selectedMode}
				activeMode={session.activeMode}
				modeBadgeText={session.modeBadgeText}
				modeDescription={session.modeDescription}
				modelSupported={session.loadedIndex.modelSupported}
				isPendingSemantic={session.isPendingSemantic}
				isEmbeddingQuery={session.isEmbeddingQuery}
				bind:inputEl={session.searchInputEl}
				onInput={(value: string) => session.handleQueryInput(value)}
				onSubmit={() => session.handleSearchSubmit()}
				onSelectMode={(mode: SearchMode) => session.setMode(mode)}
				onClear={() => session.clearQuery()}
			/>

			<ResultsPanel
				query={session.query}
				selectedSubject={session.selectedSubject}
				scopedPageCount={session.scopedPageCount}
				totalPageCount={session.loadedIndex.header.stats.page_count}
				totalMatches={session.totalMatches}
				displayHits={session.displayHits}
				activeHitIndex={session.activeHitIndex}
				searchMs={session.searchMs}
				activeMode={session.activeMode}
				hitBreakdown={session.hitBreakdown}
				searchError={session.searchError}
				isPendingSemantic={session.isPendingSemantic}
				isEmbeddingQuery={session.isEmbeddingQuery}
				semanticAvailable={session.semanticAvailable}
				semanticState={session.semanticState}
				pdfMap={session.pdfMap}
				copiedKey={session.copiedKey}
				bind:resultsListEl={session.resultsListEl}
				onOpenHit={(hit: SearchHit) => session.openPdfHit(hit)}
				onCopyHit={(hit: SearchHit) => void session.copyReference(hit)}
			/>
		{/if}
	</main>

	{#if session.appState === 'loaded' && session.loadedIndex && session.folder}
		<HealthPanel
			index={session.loadedIndex}
			drift={session.drift}
			driftCount={session.driftCount}
			scannedFiles={session.scannedFiles}
			errorFiles={session.errorFiles}
			modelMismatch={session.modelMismatch}
			semanticState={session.semanticState}
			semanticDevice={session.semanticDevice}
			semanticProgress={session.semanticProgress}
			semanticStatusText={session.semanticStatusText}
			semanticError={session.semanticError}
			indexCommand={session.indexCommand}
			commandCopied={session.commandCopied}
			useLocalClone={session.useLocalClone}
			canReloadFolder={session.canReloadFolder}
			isReloadingFolder={session.isReloadingFolder}
			onCopyCommand={() => void session.copyCommand()}
			onToggleLocalClone={() => session.toggleLocalClone()}
			onReloadFolder={() => void session.reloadActiveFolder()}
			onRetrySemantic={() => session.retrySemanticWorker()}
		/>
	{/if}
</div>
