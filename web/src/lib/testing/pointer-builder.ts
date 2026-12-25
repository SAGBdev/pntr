import {
	FLAG_GZIP_PAYLOAD,
	FLAG_VECTORS_PRESENT,
	POINTER_MAGIC,
	SUPPORTED_CONTAINER_VERSION,
	type PointerHeader,
	type PointerPayload
} from '../pointer';

const textEncoder = new TextEncoder();

export interface BuildPointerOptions {
	header: PointerHeader;
	payload: PointerPayload;
	scales?: Float32Array;
	vectors?: Int8Array;
	containerVersion?: number;
	magic?: string;
	gzip?: boolean;
	includeVectors?: boolean;
}

export function quantizeSymmetricInt8(vec: Float32Array): { scale: number; q: Int8Array } {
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

async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
	const copy = new Uint8Array(bytes);
	const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function buildPointerBuffer(options: BuildPointerOptions): Promise<ArrayBuffer> {
	const magic = options.magic ?? POINTER_MAGIC;
	const containerVersion = options.containerVersion ?? SUPPORTED_CONTAINER_VERSION;
	const gzip = options.gzip ?? true;
	const includeVectors = options.includeVectors ?? options.vectors !== undefined;

	const headerBytes = textEncoder.encode(JSON.stringify(options.header));
	const rawPayloadBytes = textEncoder.encode(JSON.stringify(options.payload));
	const payloadBytes = gzip ? await gzipBytes(rawPayloadBytes) : rawPayloadBytes;

	const scales = includeVectors ? (options.scales ?? new Float32Array(0)) : new Float32Array(0);
	const vectors = includeVectors ? (options.vectors ?? new Int8Array(0)) : new Int8Array(0);
	const vectorsLen = includeVectors ? scales.byteLength + vectors.byteLength : 0;

	const unalignedEnd = 24 + headerBytes.byteLength + payloadBytes.byteLength;
	const vectorsOffset = (unalignedEnd + 3) & ~3;
	const totalLen = vectorsOffset + vectorsLen;

	const buffer = new ArrayBuffer(totalLen);
	const out = new Uint8Array(buffer);
	const view = new DataView(buffer);

	for (let i = 0; i < 4; i++) {
		view.setUint8(i, magic.charCodeAt(i) || 0);
	}
	const flags = (gzip ? FLAG_GZIP_PAYLOAD : 0) | (includeVectors ? FLAG_VECTORS_PRESENT : 0);
	view.setUint16(4, containerVersion, true);
	view.setUint16(6, flags, true);
	view.setUint32(8, headerBytes.byteLength, true);
	view.setUint32(12, payloadBytes.byteLength, true);
	view.setUint32(16, vectorsLen, true);
	view.setUint32(20, 0, true);

	out.set(headerBytes, 24);
	out.set(payloadBytes, 24 + headerBytes.byteLength);

	if (includeVectors && vectorsLen > 0) {
		out.set(new Uint8Array(scales.buffer, scales.byteOffset, scales.byteLength), vectorsOffset);
		out.set(
			new Uint8Array(vectors.buffer, vectors.byteOffset, vectors.byteLength),
			vectorsOffset + scales.byteLength
		);
	}

	return buffer;
}
