import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildPointerBuffer, quantizeSymmetricInt8 } from '../lib/testing/pointer-builder';
import type { PointerHeader, PointerPayload } from '../lib/pointer';

function sha256Hex(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function makeMinimalPdf(label: string): Uint8Array {
	const safe = label.replaceAll('(', '\\(').replaceAll(')', '\\)');
	const stream = `BT /F1 12 Tf 72 720 Td (${safe}) Tj ET`;
	const pdf = [
		'%PDF-1.4',
		'1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
		'2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
		'3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
		`4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream endobj`,
		'5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
		'xref',
		'0 6',
		'0000000000 65535 f ',
		'0000000009 00000 n ',
		'0000000058 00000 n ',
		'0000000115 00000 n ',
		'0000000241 00000 n ',
		'0000000340 00000 n ',
		'trailer << /Size 6 /Root 1 0 R >>',
		'startxref',
		'410',
		'%%EOF'
	].join('\n');
	return new TextEncoder().encode(pdf);
}

interface FixtureOptions {
	includePointer?: boolean;
	includeDriftPdf?: boolean;
	modelId?: string;
	schemaVersion?: number;
}

async function createFolderFixture(options: FixtureOptions = {}): Promise<string> {
	const includePointer = options.includePointer ?? true;
	const includeDriftPdf = options.includeDriftPdf ?? true;
	const modelId = options.modelId ?? 'multilingual-e5-small';
	const schemaVersion = options.schemaVersion ?? 1;

	const root = mkdtempSync(join(tmpdir(), 'pntr-e2e-'));
	const folder = join(root, 'uni-notes');
	mkdirSync(join(folder, 'Fisica'), { recursive: true });
	mkdirSync(join(folder, 'Algebra'), { recursive: true });

	const gaussPdf = makeMinimalPdf('Gauss');
	const algebraPdf = makeMinimalPdf('Matrices');
	const scannedPdf = makeMinimalPdf('Scan');
	const extraPdf = makeMinimalPdf('New');

	writeFileSync(join(folder, 'Fisica', 'unidad-2.pdf'), gaussPdf);
	writeFileSync(join(folder, 'Algebra', 'matrices.pdf'), algebraPdf);
	writeFileSync(join(folder, 'Algebra', 'scan.pdf'), scannedPdf);
	if (includeDriftPdf) {
		writeFileSync(join(folder, 'Fisica', 'nuevo.pdf'), extraPdf);
	}

	if (includePointer) {
		const page0Text =
			'Unidad 2: Física y ley de Gauss\nEl flujo eléctrico atraviesa la superficie cerrada.';
		const page1Text =
			'Matrices simétricas: autovalores y autovectores.\nVer ecuación (2.4) y teorema espectral.';
		const payload: PointerPayload = {
			files: [
				{
					path: 'Fisica/unidad-2.pdf',
					size: gaussPdf.byteLength,
					fast_hash: sha256Hex(gaussPdf),
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				},
				{
					path: 'Algebra/matrices.pdf',
					size: algebraPdf.byteLength,
					fast_hash: sha256Hex(algebraPdf),
					page_count: 2,
					scanned_pages: [],
					status: 'ok'
				},
				{
					path: 'Algebra/scan.pdf',
					size: scannedPdf.byteLength,
					fast_hash: sha256Hex(scannedPdf),
					page_count: 1,
					scanned_pages: [1],
					status: 'scanned'
				}
			],
			pages: [
				[0, 1, page0Text],
				[1, 2, page1Text]
			],
			chunks: [
				[0, 0, page0Text.length],
				[1, 0, page1Text.length]
			]
		};

		const dims = 384;
		const scales = new Float32Array(2);
		const vectors = new Int8Array(2 * dims);
		for (let c = 0; c < 2; c++) {
			const v = new Float32Array(dims);
			v[c] = 1;
			const { scale, q } = quantizeSymmetricInt8(v);
			scales[c] = scale;
			vectors.set(q, c * dims);
		}

		const header: PointerHeader = {
			schema_version: schemaVersion,
			indexer_version: '0.1.0',
			generated_at: '2026-12-25T12:00:00Z',
			model: {
				provider: 'onnx-local',
				id: modelId,
				dtype: 'q8',
				dims,
				pooling: 'mean',
				normalize: true
			},
			stats: {
				file_count: payload.files.length,
				scanned_file_count: 1,
				page_count: payload.pages.length,
				chunk_count: payload.chunks.length
			},
			quantization: {
				scheme: 'per-vector-symmetric-int8',
				scales_dtype: 'float32'
			}
		};

		const buf = await buildPointerBuffer({ header, payload, scales, vectors });
		writeFileSync(join(folder, '.pntr'), new Uint8Array(buf));
	}

	return root;
}

test('empty state renders folder picker and uvx command', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator('main')).toHaveAttribute('data-state', 'empty');
	await expect(page.locator('h1')).toHaveText('pntr');
	await expect(
		page.getByText(
			'uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index <folder>'
		)
	).toBeVisible();

	await page.getByRole('button', { name: 'Using a local clone? Switch to ./indexer' }).click();
	await expect(page.getByText('uvx --from ./indexer pntr index <folder>')).toBeVisible();

	await page.getByRole('button', { name: 'No local clone? Switch to GitHub command' }).click();
	await expect(
		page.getByText(
			'uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index <folder>'
		)
	).toBeVisible();
});

test('missing .pntr state detects PDFs and shows index command', async ({ page }) => {
	const root = await createFolderFixture({ includePointer: false, includeDriftPdf: false });
	try {
		await page.goto('/');
		await page.locator('#folder-input').setInputFiles(join(root, 'uni-notes'));

		await expect(page.locator('main')).toHaveAttribute('data-state', 'missing-index');
		await expect(page.getByRole('heading', { name: 'Missing .pntr index' })).toBeVisible();
		await expect(page.getByText('3', { exact: true })).toBeVisible();
		await expect(
			page.getByText(
				'uvx --from "git+https://github.com/SAGBdev/pntr#subdirectory=indexer" pntr index "uni-notes"'
			)
		).toBeVisible();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('loaded folder surfaces warnings, searches across modes, filters subjects, and opens #page=N', async ({
	page,
	context
}) => {
	// Keep the E2E test fast and offline: stub Hugging Face requests if the worker tries to fetch.
	await context.route('https://huggingface.co/**', (route) => route.abort());

	const root = await createFolderFixture({ includePointer: true, includeDriftPdf: true });
	try {
		await page.goto('/');
		await page.locator('#folder-input').setInputFiles(join(root, 'uni-notes'));

		await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');
		const driftPill = page.getByText('1 drift');
		await expect(driftPill).toBeVisible();
		await driftPill.click();
		await expect(page.getByText('Drift warning: 1 added, 0 modified, 0 deleted')).toBeVisible();
		await driftPill.click();

		const scannedPill = page.getByText('1 scanned');
		await expect(scannedPill).toBeVisible();
		await scannedPill.click();
		await expect(
			page.getByText('Scanned PDFs warning: 1 file with image-only pages')
		).toBeVisible();
		await scannedPill.click();

		const searchInput = page.locator('#search-input');

		// Lexical search with Spanish diacritic folding ("fisica" matches "Física")
		await searchInput.fill('fisica');
		await expect(page.locator('mark').first()).toHaveText('Física');
		await expect(page.getByText('unidad-2.pdf', { exact: true })).toBeVisible();

		// Quoted phrase lexical search
		await searchInput.fill('"flujo eléctrico"');
		await expect(page.getByText('unidad-2.pdf', { exact: true })).toBeVisible();
		await expect(page.getByText('matrices.pdf', { exact: true })).toHaveCount(0);

		// Regex search matching equation number
		await searchInput.fill('/\\(\\d+\\.\\d+\\)/');
		await expect(page.locator('output[data-mode="regex"]')).toContainText('AUTO → REGEX');
		await expect(page.getByText('matrices.pdf', { exact: true })).toBeVisible();
		await expect(page.locator('mark').first()).toHaveText('(2.4)');

		// Subject filter restricts results
		await page.getByRole('button', { name: 'Fisica', exact: true }).click();
		await expect(page.getByText('No matches found.')).toBeVisible();
		await page.getByRole('button', { name: 'Algebra', exact: true }).click();
		await expect(page.getByText('matrices.pdf', { exact: true })).toBeVisible();

		// Open PDF opens a new tab with #page=2
		const [popup] = await Promise.all([
			page.waitForEvent('popup'),
			page.getByRole('button', { name: 'Open PDF' }).first().click()
		]);
		expect(popup.url()).toMatch(/^blob:.*#page=2&view=FitH(,\d+)?$/);
		await popup.close();

		// Copy button updates label (permission granted where supported)
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		await page.getByRole('button', { name: 'Copy "matrices.pdf p.2"' }).click();
		await expect(page.getByRole('button', { name: 'Copied' })).toBeVisible();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('unsupported model disables hybrid mode while keeping regex and lexical active', async ({
	page
}) => {
	const root = await createFolderFixture({
		includePointer: true,
		includeDriftPdf: false,
		modelId: 'future-unsupported-model'
	});
	try {
		await page.goto('/');
		await page.locator('#folder-input').setInputFiles(join(root, 'uni-notes'));

		await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');
		await expect(page.locator('main')).toHaveAttribute('data-model-mismatch', 'true');
		await expect(page.getByRole('button', { name: /^Hybrid\b/ })).toBeDisabled();
		await expect(page.getByText('Semantic mode is disabled')).toBeVisible();

		await page.locator('#search-input').fill('autovalores');
		await expect(page.getByText('matrices.pdf', { exact: true })).toBeVisible();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('incompatible schema version blocks loading cleanly', async ({ page }) => {
	const root = await createFolderFixture({
		includePointer: true,
		includeDriftPdf: false,
		schemaVersion: 99
	});
	try {
		await page.goto('/');
		await page.locator('#folder-input').setInputFiles(join(root, 'uni-notes'));

		await expect(page.locator('main')).toHaveAttribute('data-state', 'schema-mismatch');
		await expect(page.getByRole('heading', { name: 'Incompatible index version' })).toBeVisible();
		await expect(page.getByText('Unsupported schema version 99')).toBeVisible();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('keyboard navigation and theme toggle work end-to-end', async ({ page, context }) => {
	await context.route('https://huggingface.co/**', (route) => route.abort());
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);

	const root = await createFolderFixture({ includePointer: true, includeDriftPdf: false });
	try {
		await page.goto('/');

		// Theme toggle switches document color-scheme attribute
		const themeToggle = page.getByRole('switch', { name: /Switch to (light|dark) theme/i });
		await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
		await themeToggle.click();
		await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

		await page.locator('#folder-input').setInputFiles(join(root, 'uni-notes'));
		await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');

		// '/' focuses search input
		await page.keyboard.press('/');
		const searchInput = page.locator('#search-input');
		await expect(searchInput).toBeFocused();

		// Search matching both pages via regex
		await searchInput.fill('/Unidad|Matrices/');
		const rows = page.locator('article[data-match-kind]');
		await expect(rows).toHaveCount(2);

		// ArrowDown moves active cursor onto first result
		await page.keyboard.press('ArrowDown');
		await expect(rows.nth(0)).toHaveAttribute('data-active', 'true');

		await page.keyboard.press('ArrowDown');
		await expect(rows.nth(1)).toHaveAttribute('data-active', 'true');

		await page.keyboard.press('ArrowUp');
		await expect(rows.nth(0)).toHaveAttribute('data-active', 'true');

		// Enter opens active result in a popup tab
		const [popup] = await Promise.all([page.waitForEvent('popup'), page.keyboard.press('Enter')]);
		expect(popup.url()).toMatch(/^blob:.*#page=\d+&view=FitH(,\d+)?$/);
		await popup.close();

		// Escape clears query, second Escape blurs input
		await searchInput.focus();
		await page.keyboard.press('Escape');
		await expect(searchInput).toHaveValue('');
		await page.keyboard.press('Escape');
		await expect(searchInput).not.toBeFocused();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
