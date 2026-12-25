import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { pipeline } from '../web/node_modules/@huggingface/transformers/dist/transformers.node.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

function dot(a, b) {
	let sum = 0;
	for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
	return sum;
}

function norm(a) {
	return Math.sqrt(dot(a, a));
}

function cosine(a, b) {
	return dot(a, b) / (norm(a) * norm(b));
}

function quantizeSymmetricInt8(vec) {
	let maxAbs = 0;
	for (let i = 0; i < vec.length; i++) {
		const abs = Math.abs(vec[i]);
		if (abs > maxAbs) maxAbs = abs;
	}
	const scale = maxAbs === 0 ? 1 : maxAbs / 127.0;
	const q = new Int8Array(vec.length);
	for (let i = 0; i < vec.length; i++) {
		const v = Math.round(vec[i] / scale);
		q[i] = v < -127 ? -127 : v > 127 ? 127 : v;
	}
	return { scale, q };
}

function quantizedDot(queryVec, scale, q) {
	let sum = 0;
	for (let i = 0; i < queryVec.length; i++) sum += queryVec[i] * q[i];
	return scale * sum;
}

async function main() {
	const registry = JSON.parse(await readFile(resolve(repoRoot, 'shared/models.json'), 'utf8'));
	const model = registry.models[registry.default_model];
	const pyData = JSON.parse(await readFile(resolve(__dirname, 'py_vectors.json'), 'utf8'));

	if (pyData.model_id !== model.id) {
		throw new Error(`Model mismatch: py=${pyData.model_id}, registry=${model.id}`);
	}

	const loadStart = performance.now();
	const extractor = await pipeline('feature-extraction', model.hf_repo, {
		dtype: model.dtype
	});
	const loadMs = performance.now() - loadStart;

	let minFloatCosine = Infinity;
	let minInt8Score = Infinity;

	console.log(`model_id: ${model.id} (dtype=${model.dtype}, dims=${model.dims})`);
	console.log(`js model load: ${loadMs.toFixed(1)} ms`);
	console.log('');

	for (let i = 0; i < pyData.inputs.length; i++) {
		const text = pyData.inputs[i];
		const pyVec = pyData.vectors[i];

		const out = await extractor(text, {
			pooling: model.pooling,
			normalize: model.normalize
		});
		const jsVec = Array.from(out.data);

		if (jsVec.length !== model.dims || pyVec.length !== model.dims) {
			console.error(`Dimension mismatch at index ${i}: js=${jsVec.length}, py=${pyVec.length}, expected=${model.dims}`);
			process.exitCode = 1;
			return;
		}

		const floatCos = cosine(pyVec, jsVec);
		const { scale, q } = quantizeSymmetricInt8(pyVec);
		const int8Score = quantizedDot(jsVec, scale, q);

		if (floatCos < minFloatCosine) minFloatCosine = floatCos;
		if (int8Score < minInt8Score) minInt8Score = int8Score;

		const preview = text.length > 52 ? `${text.slice(0, 52)}...` : text;
		console.log(`[${i}] f32_cos=${floatCos.toFixed(6)}  int8_score=${int8Score.toFixed(6)}  ${JSON.stringify(preview)}`);
	}

	// Warm single-query latency (1 warmup + 5 timed runs)
	const sampleQuery = pyData.inputs[0];
	await extractor(sampleQuery, { pooling: model.pooling, normalize: model.normalize });
	const runs = [];
	for (let r = 0; r < 5; r++) {
		const t0 = performance.now();
		await extractor(sampleQuery, { pooling: model.pooling, normalize: model.normalize });
		runs.push(performance.now() - t0);
	}
	runs.sort((a, b) => a - b);
	const medianMs = runs[Math.floor(runs.length / 2)];
	const avgMs = runs.reduce((a, b) => a + b, 0) / runs.length;

	console.log('');
	console.log(`py warm single-query: ${pyData.py_warm_ms.toFixed(2)} ms`);
	console.log(`js warm single-query: median=${medianMs.toFixed(2)} ms, avg=${avgMs.toFixed(2)} ms`);
	console.log(`min float32 cosine:   ${minFloatCosine.toFixed(6)} (threshold > 0.999)`);
	console.log(`min int8 dot score:   ${minInt8Score.toFixed(6)}`);

	if (minFloatCosine <= 0.999) {
		console.error('FAIL: float32 cosine similarity did not exceed 0.999');
		process.exitCode = 1;
	} else {
		console.log('PASS: Python vs JS ONNX parity verified');
	}
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
