import rawRegistry from '../../../shared/models.json' with { type: 'json' };

export type ModelPooling = 'mean' | 'cls' | 'none' | 'first_token' | 'eos' | 'last_token';

export type ModelDtype = 'q8' | 'fp32' | 'fp16' | 'q4' | 'q4f16' | 'int8' | 'uint8' | 'bnb4';

export interface ModelSpec {
	id: string;
	provider: string;
	hf_repo: string;
	onnx_file: string;
	license: string;
	dtype: ModelDtype;
	dims: number;
	max_tokens: number;
	pooling: ModelPooling;
	normalize: boolean;
	prefixes: {
		query: string;
		passage: string;
	};
	languages: string[];
	approx_size_mb: number;
}

export interface ModelsRegistry {
	default_model: string;
	models: Record<string, ModelSpec>;
}

export const MODELS_REGISTRY = rawRegistry as ModelsRegistry;

export const DEFAULT_MODEL_ID: string = MODELS_REGISTRY.default_model;

export function getModelSpec(id: string): ModelSpec | null {
	return Object.hasOwn(MODELS_REGISTRY.models, id) ? (MODELS_REGISTRY.models[id] ?? null) : null;
}
