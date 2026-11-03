import type {LlamaCppModel, LlamaCppProps} from '../types'

// OpenCode stores release timestamps in milliseconds. OpenAI-compatible
// servers report `created` in seconds, but tolerate already-millisecond values.
const MILLISECONDS_THRESHOLD = 1_000_000_000_000

// Basalt is identified only by its ownership marker. Other fields reported by
// Basalt (`meta.n_ctx`, `status`, `source`) are not detection signals.
export function isBasaltModel(model: Pick<LlamaCppModel, 'owned_by'>): boolean {
    return model.owned_by === 'basalt'
}

function genericToolValues(model: LlamaCppModel): boolean[] {
    const values: boolean[] = []
    if (typeof model.capabilities?.function_calling === 'boolean') {
        values.push(model.capabilities.function_calling)
    }
    if (Array.isArray(model.supported_parameters)) {
        values.push(model.supported_parameters.includes('tools'))
    }
    return values
}

export function hasGenericToolCapability(model: LlamaCppModel): boolean {
    return genericToolValues(model).length > 0
}

// Props are only fetched for Basalt models that still need them: either the
// generic tool fields are absent or the architecture does not list input
// modalities.
export function needsProps(model: LlamaCppModel): boolean {
    if (!isBasaltModel(model)) return false
    if (!hasGenericToolCapability(model)) return true
    return !(model.architecture?.input_modalities?.length)
}

// A props response only belongs to this model when the server did not provide
// an alias or the alias is the model ID itself.
export function propsMatchModel(props: LlamaCppProps, modelID: string): boolean {
    return !props.model_alias || props.model_alias === modelID
}

export function resolveContextLimit(model: LlamaCppModel): number | undefined {
    const candidates = [model.context_length, model.context_window]
    if (isBasaltModel(model)) candidates.push(model.meta?.n_ctx)
    return candidates.find(value => typeof value === 'number' && Number.isFinite(value) && value > 0)
}

export function resolveOutputLimit(model: LlamaCppModel): number | undefined {
    const output = model.meta?.llamaswap?.limit?.output
    return typeof output === 'number' && Number.isFinite(output) && output > 0 ? output : undefined
}

export function resolveToolsCapability(model: LlamaCppModel, props?: LlamaCppProps): boolean {
    const generic = genericToolValues(model)
    if (generic.length > 0) return generic.some(value => value)
    if (!isBasaltModel(model)) return false
    if (props && propsMatchModel(props, model.id)) {
        const supports = props.chat_template_caps?.supports_tool_calls
        if (typeof supports === 'boolean') return supports
    }
    // OpenCode's default is `true`; keep it when Basalt props are unavailable.
    return true
}

export function resolveBasaltInputModalities(model: LlamaCppModel, props?: LlamaCppProps): string[] {
    const architecture = model.architecture?.input_modalities
    if (architecture && architecture.length > 0) return architecture

    if (props && propsMatchModel(props, model.id) && props.modalities) {
        const modalities = ['text']
        if (props.modalities.vision === true) modalities.push('image')
        if (props.modalities.video === true) modalities.push('video')
        return modalities
    }

    return model.capabilities?.vision === true ? ['text', 'image'] : ['text']
}

export function resolveBasaltOutputModalities(model: LlamaCppModel): string[] {
    const architecture = model.architecture?.output_modalities
    return architecture && architecture.length > 0 ? architecture : ['text']
}

// Normalize a release timestamp to milliseconds. Missing, zero, or invalid
// values are left unset so OpenCode keeps its `released: 0` default.
export function releasedMilliseconds(created: unknown): number | undefined {
    if (typeof created !== 'number' || !Number.isFinite(created) || created <= 0) {
        return undefined
    }
    return created < MILLISECONDS_THRESHOLD ? Math.trunc(created * 1000) : Math.trunc(created)
}
