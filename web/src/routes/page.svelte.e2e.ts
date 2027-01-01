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
		await expect(
			page.getByRole('heading', { name: 'Missing .pntr index', exact: true })
		).toBeVisible();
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
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.goto('/');

		// Theme toggle switches document data-theme attribute
		const themeToggle = page.getByRole('button', { name: /Switch to (light|dark) theme/i });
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

test('WCAG AA contrast, hit targets, and keyboard-only traversal pass in both themes', async ({
	page,
	context
}) => {
	await context.route('https://huggingface.co/**', (route) => route.abort());
	const root = await createFolderFixture({ includePointer: true, includeDriftPdf: true });
	try {
		await page.setViewportSize({ width: 1280, height: 720 });
		await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
		await page.goto('/');
		await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
		await page.locator('#folder-input').setInputFiles(join(root, 'uni-notes'));
		await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');

		await page.locator('#search-input').fill('/Unidad|Matrices/');
		await expect(page.locator('article[data-match-kind]')).toHaveCount(2);
		await page.keyboard.press('ArrowDown');
		await expect(page.locator('article[data-match-kind]').first()).toHaveAttribute(
			'data-active',
			'true'
		);

		const auditContrast = async (themeLabel: string) => {
			await expect
				.poll(
					() =>
						page.evaluate(() => {
							for (const anim of document.getAnimations()) anim.finish();
							const canvas = document.createElement('canvas');
							canvas.width = 1;
							canvas.height = 1;
							const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
							const toRgba = (cssColor: string): [number, number, number, number] => {
								ctx.clearRect(0, 0, 1, 1);
								ctx.fillStyle = 'rgba(0,0,0,0)';
								ctx.fillStyle = cssColor;
								ctx.fillRect(0, 0, 1, 1);
								const d = ctx.getImageData(0, 0, 1, 1).data;
								return [d[0], d[1], d[2], d[3] / 255];
							};
							const composite = (
								fg: [number, number, number, number],
								bg: [number, number, number, number]
							): [number, number, number, number] => {
								const a = fg[3];
								return [
									fg[0] * a + bg[0] * (1 - a),
									fg[1] * a + bg[1] * (1 - a),
									fg[2] * a + bg[2] * (1 - a),
									1
								];
							};
							const effectiveBg = (el: Element): [number, number, number, number] => {
								const chain: string[] = [];
								let cur: Element | null = el;
								while (cur) {
									chain.push(getComputedStyle(cur).backgroundColor);
									cur = cur.parentElement;
								}
								let bg: [number, number, number, number] = [0, 0, 0, 1];
								for (let i = chain.length - 1; i >= 0; i--) {
									const c = toRgba(chain[i]);
									if (c[3] > 0) bg = composite(c, bg);
								}
								return bg;
							};
							const lum = (rgb: [number, number, number, number]) => {
								const lin = [rgb[0], rgb[1], rgb[2]].map((v) => {
									const s = v / 255;
									return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
								});
								return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
							};
							const cr = (
								c1: [number, number, number, number],
								c2: [number, number, number, number]
							) => {
								const l1 = lum(c1);
								const l2 = lum(c2);
								return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
							};

							const fails: Array<{ text: string; ratio: number }> = [];
							for (const el of document.querySelectorAll('*')) {
								const h = el as HTMLElement;
								if (h.offsetParent === null && getComputedStyle(h).position !== 'fixed') continue;
								if (h.classList.contains('sr-only') || h.getAttribute('aria-hidden') === 'true')
									continue;
								const hasText = [...h.childNodes].some(
									(n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim().length > 0
								);
								if (!hasText) continue;
								const st = getComputedStyle(h);
								if (parseFloat(st.opacity) < 0.99) continue;
								const bg = effectiveBg(h);
								const fg = composite(toRgba(st.color), bg);
								const ratio = cr(fg, bg);
								if (ratio < 4.5) {
									fails.push({
										text: h.textContent?.trim().slice(0, 32) ?? '',
										ratio: Number(ratio.toFixed(2))
									});
								}
							}
							return fails;
						}),
					{ message: `${themeLabel} contrast failures` }
				)
				.toEqual([]);
		};

		// 1. Desktop hit targets (>= 28px) on all visible interactive controls
		const undersizedDesktop = await page.evaluate(() => {
			return [...document.querySelectorAll('button, a[href], input:not(.sr-only)')]
				.filter((el) => (el as HTMLElement).offsetParent !== null)
				.map((el) => {
					const r = el.getBoundingClientRect();
					return {
						label: (el.textContent || el.getAttribute('aria-label') || el.id).trim(),
						width: Math.round(r.width),
						height: Math.round(r.height)
					};
				})
				.filter((item) => item.width < 28 || item.height < 28);
		});
		expect(undersizedDesktop, 'desktop undersized controls').toEqual([]);

		// 2. WCAG AA text contrast in dark and light themes
		await auditContrast('dark');
		await page.getByRole('button', { name: 'Switch to light theme' }).click();
		await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
		await auditContrast('light');

		// 3. Full keyboard-only traversal without invisible stops or focus traps
		await page.locator('body').click({ position: { x: 2, y: 2 } });
		const visited: Array<{ id: string; srOnly: boolean; hasFocusIndicator: boolean }> = [];
		let returnedToBody = false;
		for (let i = 0; i < 40; i++) {
			await page.keyboard.press('Tab');
			const info = await page.evaluate(() => {
				const el = document.activeElement as HTMLElement | null;
				if (!el || el === document.body) {
					return { isBody: true, id: 'BODY', srOnly: false, hasFocusIndicator: true };
				}
				const st = getComputedStyle(el);
				const row = el.closest('.input-row');
				const rowOutline = row ? getComputedStyle(row).outlineStyle : 'none';
				const hasFocusIndicator =
					(st.outlineStyle !== 'none' && parseFloat(st.outlineWidth) >= 2) ||
					(el.id === 'search-input' && rowOutline !== 'none');
				return {
					isBody: false,
					id: `${el.tagName.toLowerCase()}:${(el.textContent || el.getAttribute('aria-label') || el.id).trim().slice(0, 24)}`,
					srOnly: el.classList.contains('sr-only'),
					hasFocusIndicator
				};
			});
			if (info.isBody) {
				returnedToBody = true;
				break;
			}
			visited.push(info);
		}
		expect(returnedToBody).toBe(true);
		expect(visited.length).toBeGreaterThan(10);
		expect(visited.filter((v) => v.srOnly)).toEqual([]);
		expect(visited.filter((v) => !v.hasFocusIndicator)).toEqual([]);

		// Enter on a focused button while activeHitIndex >= 0 activates the button, not PDF popup
		const lexicalBtn = page.getByRole('button', { name: 'Lexical', exact: true });
		await lexicalBtn.focus();
		await page.keyboard.press('Enter');
		await expect(lexicalBtn).toHaveAttribute('aria-pressed', 'true');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('coarse-pointer touch targets meet >= 40px on mobile', async ({ page, context }) => {
	await context.route('https://huggingface.co/**', (route) => route.abort());
	const root = await createFolderFixture({ includePointer: true, includeDriftPdf: true });
	try {
		const cdp = await context.newCDPSession(page);
		await cdp.send('Emulation.setDeviceMetricsOverride', {
			width: 390,
			height: 844,
			deviceScaleFactor: 2,
			mobile: true
		});
		await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });

		await page.goto('/');
		expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

		const getUndersized = () =>
			page.evaluate(() =>
				[...document.querySelectorAll('button, a[href], input:not(.sr-only)')]
					.filter((el) => (el as HTMLElement).offsetParent !== null)
					.map((el) => {
						const r = el.getBoundingClientRect();
						return {
							label: (el.textContent || el.getAttribute('aria-label') || el.id).trim(),
							width: Math.round(r.width),
							height: Math.round(r.height)
						};
					})
					.filter((item) => item.width < 40 || item.height < 40)
			);

		expect(await getUndersized(), 'empty-state coarse-pointer undersized controls').toEqual([]);

		await page.locator('#folder-input').setInputFiles(join(root, 'uni-notes'));
		await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');
		await page.locator('#search-input').fill('fisica');
		await expect(page.locator('article[data-match-kind]')).toHaveCount(1);

		expect(await getUndersized(), 'loaded coarse-pointer undersized controls').toEqual([]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test('subject rail shows tabular PDF counts, truncates long names, and auto-hides for flat folders', async ({
	page,
	context
}) => {
	await context.route('https://huggingface.co/**', (route) => route.abort());

	const longSubject = 'Analisis-Matematico-Superior-Y-Ecuaciones-Diferenciales-2026';
	const multiRoot = mkdtempSync(join(tmpdir(), 'pntr-subj-multi-'));
	const flatRoot = mkdtempSync(join(tmpdir(), 'pntr-subj-flat-'));
	try {
		// 1. Multi-subject folder with a very long subject name
		const multiFolder = join(multiRoot, 'multi-notes');
		mkdirSync(join(multiFolder, 'Fisica'), { recursive: true });
		mkdirSync(join(multiFolder, longSubject), { recursive: true });
		const pdfA = makeMinimalPdf('Gauss');
		const pdfB = makeMinimalPdf('Calculus 1');
		const pdfC = makeMinimalPdf('Calculus 2');
		writeFileSync(join(multiFolder, 'Fisica', 'unidad-1.pdf'), pdfA);
		writeFileSync(join(multiFolder, longSubject, 'guia-1.pdf'), pdfB);
		writeFileSync(join(multiFolder, longSubject, 'guia-2.pdf'), pdfC);

		const multiPayload: PointerPayload = {
			files: [
				{
					path: 'Fisica/unidad-1.pdf',
					size: pdfA.byteLength,
					fast_hash: sha256Hex(pdfA),
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				},
				{
					path: `${longSubject}/guia-1.pdf`,
					size: pdfB.byteLength,
					fast_hash: sha256Hex(pdfB),
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				},
				{
					path: `${longSubject}/guia-2.pdf`,
					size: pdfC.byteLength,
					fast_hash: sha256Hex(pdfC),
					page_count: 1,
					scanned_pages: [],
					status: 'ok'
				}
			],
			pages: [
				[0, 1, 'Ley de Gauss'],
				[1, 1, 'Series de Fourier'],
				[2, 1, 'Transformada de Laplace']
			],
			chunks: [
				[0, 0, 12],
				[1, 0, 17],
				[2, 0, 23]
			]
		};
		const multiBuf = await buildPointerBuffer({
			header: {
				schema_version: 1,
				indexer_version: '0.3.0',
				generated_at: '2026-12-25T12:00:00Z',
				model: {
					provider: 'onnx-local',
					id: 'multilingual-e5-small',
					dtype: 'q8',
					dims: 384,
					pooling: 'mean',
					normalize: true
				},
				stats: { file_count: 3, scanned_file_count: 0, page_count: 3, chunk_count: 3 },
				quantization: { scheme: 'per-vector-symmetric-int8', scales_dtype: 'float32' }
			},
			payload: multiPayload,
			includeVectors: false
		});
		writeFileSync(join(multiFolder, '.pntr'), new Uint8Array(multiBuf));

		await page.setViewportSize({ width: 1280, height: 720 });
		await page.goto('/');
		await page.locator('#folder-input').setInputFiles(multiFolder);
		await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');
		await expect(page.locator('main')).toHaveAttribute('data-has-subjects', 'true');

		const allBtn = page.getByRole('button', { name: 'All', exact: true });
		await expect(allBtn.locator('.subject-count')).toHaveText('3');
		await expect(allBtn).toHaveAttribute('title', 'All subjects (3 PDFs)');

		const fisicaBtn = page.getByRole('button', { name: 'Fisica', exact: true });
		await expect(fisicaBtn.locator('.subject-count')).toHaveText('1');
		await expect(fisicaBtn).toHaveAttribute('title', 'Fisica (1 PDF)');

		const longBtn = page.getByRole('button', { name: longSubject, exact: true });
		await expect(longBtn.locator('.subject-count')).toHaveText('2');
		await expect(longBtn).toHaveAttribute('title', `${longSubject} (2 PDFs)`);

		// Count renders in tabular monospace and long label truncates without horizontal page overflow
		const railMetrics = await longBtn.evaluate((btn) => {
			const label = btn.querySelector('.subject-label') as HTMLElement;
			const count = btn.querySelector('.subject-count') as HTMLElement;
			return {
				tabular: getComputedStyle(count).fontVariantNumeric,
				truncated: label.scrollWidth > label.clientWidth,
				overflowX: document.documentElement.scrollWidth > window.innerWidth
			};
		});
		expect(railMetrics.tabular).toContain('tabular-nums');
		expect(railMetrics.truncated).toBe(true);
		expect(railMetrics.overflowX).toBe(false);

		// Split-screen (800x720) and mobile (390x844) keep zero horizontal overflow
		for (const vp of [
			{ width: 800, height: 720 },
			{ width: 390, height: 844 }
		]) {
			await page.setViewportSize(vp);
			const hasOverflow = await page.evaluate(
				() => document.documentElement.scrollWidth > window.innerWidth
			);
			expect(hasOverflow, `overflow at ${vp.width}x${vp.height}`).toBe(false);
		}

		// 2. Flat folder (only root-level PDFs -> subjects === ['(root)']) hides subject rail
		const flatFolder = join(flatRoot, 'flat-notes');
		mkdirSync(flatFolder, { recursive: true });
		writeFileSync(join(flatFolder, 'apuntes.pdf'), pdfA);
		writeFileSync(join(flatFolder, 'ejercicios.pdf'), pdfB);
		const flatBuf = await buildPointerBuffer({
			header: {
				schema_version: 1,
				indexer_version: '0.3.0',
				generated_at: '2026-12-25T12:00:00Z',
				model: {
					provider: 'onnx-local',
					id: 'multilingual-e5-small',
					dtype: 'q8',
					dims: 384,
					pooling: 'mean',
					normalize: true
				},
				stats: { file_count: 2, scanned_file_count: 0, page_count: 2, chunk_count: 2 },
				quantization: { scheme: 'per-vector-symmetric-int8', scales_dtype: 'float32' }
			},
			payload: {
				files: [
					{
						path: 'apuntes.pdf',
						size: pdfA.byteLength,
						fast_hash: sha256Hex(pdfA),
						page_count: 1,
						scanned_pages: [],
						status: 'ok'
					},
					{
						path: 'ejercicios.pdf',
						size: pdfB.byteLength,
						fast_hash: sha256Hex(pdfB),
						page_count: 1,
						scanned_pages: [],
						status: 'ok'
					}
				],
				pages: [
					[0, 1, 'Ley de Gauss'],
					[1, 1, 'Series de Fourier']
				],
				chunks: [
					[0, 0, 12],
					[1, 0, 17]
				]
			},
			includeVectors: false
		});
		writeFileSync(join(flatFolder, '.pntr'), new Uint8Array(flatBuf));

		await page.setViewportSize({ width: 1280, height: 720 });
		await page.locator('#folder-input').setInputFiles(flatFolder);
		await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');
		await expect(page.locator('main')).toHaveAttribute('data-has-subjects', 'false');
		await expect(page.locator('fieldset[aria-label="Subject filter"]')).toHaveCount(0);

		// Search + Results span the full width of <main>
		const fullWidth = await page.evaluate(() => {
			const mainW = document.querySelector('main')!.getBoundingClientRect().width;
			const searchW = document.querySelector('.area-search')!.getBoundingClientRect().width;
			const resultsW = document.querySelector('.area-results')!.getBoundingClientRect().width;
			return {
				searchFull: Math.abs(mainW - searchW) < 2,
				resultsFull: Math.abs(mainW - resultsW) < 2
			};
		});
		expect(fullWidth).toEqual({ searchFull: true, resultsFull: true });
	} finally {
		rmSync(multiRoot, { recursive: true, force: true });
		rmSync(flatRoot, { recursive: true, force: true });
	}
});

test('EmptyState drag-and-drop rejects invalid drops, shows loading state, and loads folders via both APIs', async ({
	page,
	context
}) => {
	await context.route('https://huggingface.co/**', (route) => route.abort());
	const pdfBytes = Array.from(makeMinimalPdf('Gauss'));
	const pdfHash = sha256Hex(new Uint8Array(pdfBytes));
	const payload: PointerPayload = {
		files: [
			{
				path: 'Fisica/unidad-2.pdf',
				size: pdfBytes.length,
				fast_hash: pdfHash,
				page_count: 1,
				scanned_pages: [],
				status: 'ok'
			}
		],
		pages: [[0, 1, 'Ley de Gauss y flujo eléctrico']],
		chunks: [[0, 0, 30]]
	};
	const pointerBuf = await buildPointerBuffer({
		header: {
			schema_version: 1,
			indexer_version: '0.3.0',
			generated_at: '2026-12-25T12:00:00Z',
			model: {
				provider: 'onnx-local',
				id: 'multilingual-e5-small',
				dtype: 'q8',
				dims: 384,
				pooling: 'mean',
				normalize: true
			},
			stats: { file_count: 1, scanned_file_count: 0, page_count: 1, chunk_count: 1 },
			quantization: { scheme: 'per-vector-symmetric-int8', scales_dtype: 'float32' }
		},
		payload,
		includeVectors: false
	});
	const pointerBytes = Array.from(new Uint8Array(pointerBuf));

	await page.goto('/');
	const dropZone = page.locator('section.empty-layout');
	const heroCard = page.locator('article.hero-card');

	// 1. Visual drag-over cue turns on for file drags and clears on dragleave
	await dropZone.evaluate((el) => {
		const dt = { types: ['Files'], dropEffect: 'none', files: [], items: [] };
		const enter = new Event('dragenter', { bubbles: true, cancelable: true });
		Object.defineProperty(enter, 'dataTransfer', { value: dt });
		el.dispatchEvent(enter);
	});
	await expect(heroCard).toHaveAttribute('data-drag-over', 'true');
	await expect(page.getByText('Drop folder to open')).toBeVisible();

	await dropZone.evaluate((el) => {
		el.dispatchEvent(new Event('dragleave', { bubbles: true, cancelable: true }));
	});
	await expect(heroCard).not.toHaveAttribute('data-drag-over', 'true');

	// 2. Multiple dropped items are rejected unambiguously
	await dropZone.evaluate((el) => {
		const item = {
			kind: 'file',
			getAsFileSystemHandle: () => Promise.resolve({ kind: 'directory', name: 'A' })
		};
		const dt = { types: ['Files'], dropEffect: 'none', files: [], items: [item, item] };
		const drop = new Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(drop, 'dataTransfer', { value: dt });
		el.dispatchEvent(drop);
	});
	await expect(page.getByRole('alert')).toContainText('Drop a single folder');

	// 3. Dropping a single loose file is rejected
	await dropZone.evaluate((el) => {
		const dt = {
			types: ['Files'],
			dropEffect: 'none',
			files: [],
			items: [
				{
					kind: 'file',
					getAsFileSystemHandle: () => Promise.resolve({ kind: 'file', name: 'notes.pdf' })
				}
			]
		};
		const drop = new Event('drop', { bubbles: true, cancelable: true });
		Object.defineProperty(drop, 'dataTransfer', { value: dt });
		el.dispatchEvent(drop);
	});
	await expect(page.getByRole('alert')).toContainText('not individual files');

	// 4. Slow getAsFileSystemHandle() directory drop displays loading indicator, then loads
	await dropZone.evaluate(
		(el, data) => {
			let release!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			(window as unknown as Record<string, () => void>).__releaseDrop = release;

			const pdfFile = new File([new Uint8Array(data.pdfBytes)], 'unidad-2.pdf', {
				type: 'application/pdf'
			});
			const ptrFile = new File([new Uint8Array(data.pointerBytes)], '.pntr');

			const dirHandle = {
				kind: 'directory',
				name: 'dropped-handle-uni',
				queryPermission: () => Promise.resolve('granted'),
				async *entries() {
					await gate;
					yield ['.pntr', { kind: 'file', name: '.pntr', getFile: () => Promise.resolve(ptrFile) }];
					yield [
						'Fisica',
						{
							kind: 'directory',
							name: 'Fisica',
							async *entries() {
								await Promise.resolve();
								yield [
									'unidad-2.pdf',
									{ kind: 'file', name: 'unidad-2.pdf', getFile: () => Promise.resolve(pdfFile) }
								];
							}
						}
					];
				}
			};
			const dt = {
				types: ['Files'],
				dropEffect: 'none',
				files: [],
				items: [{ kind: 'file', getAsFileSystemHandle: () => Promise.resolve(dirHandle) }]
			};
			const drop = new Event('drop', { bubbles: true, cancelable: true });
			Object.defineProperty(drop, 'dataTransfer', { value: dt });
			el.dispatchEvent(drop);
		},
		{ pdfBytes, pointerBytes }
	);

	await expect(heroCard).toHaveAttribute('aria-busy', 'true');
	await expect(heroCard.getByRole('status')).toContainText('Scanning folder…');

	await page.evaluate(() => (window as unknown as Record<string, () => void>).__releaseDrop());
	await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');
	await expect(page.locator('.folder-name')).toHaveText('dropped-handle-uni');
	await page.locator('#search-input').fill('gauss');
	await expect(page.getByText('unidad-2.pdf', { exact: true })).toBeVisible();

	// 5. Fallback webkitGetAsEntry() drop loads identically on fresh page
	await page.goto('/');
	await page.locator('section.empty-layout').evaluate(
		(el, data) => {
			const pdfFile = new File([new Uint8Array(data.pdfBytes)], 'unidad-2.pdf', {
				type: 'application/pdf'
			});
			const ptrFile = new File([new Uint8Array(data.pointerBytes)], '.pntr');

			const makeReader = (children: unknown[]) => {
				let done = false;
				return {
					readEntries: (ok: (entries: unknown[]) => void) => {
						if (done) {
							ok([]);
							return;
						}
						done = true;
						ok(children);
					}
				};
			};

			const rootEntry = {
				isFile: false,
				isDirectory: true,
				name: 'dropped-entry-uni',
				createReader: () =>
					makeReader([
						{
							isFile: true,
							isDirectory: false,
							name: '.pntr',
							file: (ok: (f: File) => void) => ok(ptrFile)
						},
						{
							isFile: false,
							isDirectory: true,
							name: 'Fisica',
							createReader: () =>
								makeReader([
									{
										isFile: true,
										isDirectory: false,
										name: 'unidad-2.pdf',
										file: (ok: (f: File) => void) => ok(pdfFile)
									}
								])
						}
					])
			};

			const dt = {
				types: ['Files'],
				dropEffect: 'none',
				files: [],
				items: [{ kind: 'file', webkitGetAsEntry: () => rootEntry }]
			};
			const drop = new Event('drop', { bubbles: true, cancelable: true });
			Object.defineProperty(drop, 'dataTransfer', { value: dt });
			el.dispatchEvent(drop);
		},
		{ pdfBytes, pointerBytes }
	);

	await expect(page.locator('main')).toHaveAttribute('data-state', 'loaded');
	await expect(page.locator('.folder-name')).toHaveText('dropped-entry-uni');
	await page.locator('#search-input').fill('gauss');
	await expect(page.getByText('unidad-2.pdf', { exact: true })).toBeVisible();
});
