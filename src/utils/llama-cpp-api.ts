import type {LlamaCppModel, LlamaCppModelsResponse, LlamaCppProps} from '../types'
import {needsProps, propsMatchModel} from './model-metadata'

const DEFAULT_LLAMA_CPP_URL = "http://127.0.0.1:1234"
const LLAMA_CPP_MODELS_ENDPOINT = "/v1/models"
const LLAMA_CPP_PROPS_ENDPOINT = "/props"

// Normalize base URL to ensure consistent format
export function normalizeBaseURL(baseURL: string = DEFAULT_LLAMA_CPP_URL): string {
    // Remove trailing slash
    let normalized = baseURL.replace(/\/+$/, '')

    // Remove /v1 suffix if present
    if (normalized.endsWith('/v1')) {
        normalized = normalized.slice(0, -3)
    }

    return normalized
}

// Build full API URL with endpoint
export function buildAPIURL(baseURL: string, endpoint: string = LLAMA_CPP_MODELS_ENDPOINT): string {
    const normalized = normalizeBaseURL(baseURL)
    return `${normalized}${endpoint}`
}

// Check if llama.cpp is accessible
export async function checkLlamaCppHealth(baseURL: string = DEFAULT_LLAMA_CPP_URL): Promise<boolean> {
    try {
        const url = buildAPIURL(baseURL)
        const response = await fetch(url, {
            method: "GET",
            signal: AbortSignal.timeout(3000),
        })
        return response.ok
    } catch {
        return false
    }
}

// Discover models from llama.cpp API
export async function discoverLlamaCppModels(baseURL: string = DEFAULT_LLAMA_CPP_URL): Promise<LlamaCppModel[]> {
    try {
        const url = buildAPIURL(baseURL)
        const response = await fetch(url, {
            method: "GET",
            headers: {
                "Content-Type": "application/json",
            },
            signal: AbortSignal.timeout(3000),
        })

        if (!response.ok) {
            return []
        }

        const data = (await response.json()) as LlamaCppModelsResponse
        const models = data.data ?? []

        // Enrich Basalt models with the per-model props they still need.
        const props = await discoverLlamaCppProps(baseURL, models)
        for (const model of models) {
            const modelProps = props.get(model.id)
            if (modelProps) model.props = modelProps
        }

        return models
    } catch (error) {
        throw new Error(`Failed to discover models: ${error instanceof Error ? error.message : String(error)}`)
    }
}

// Build the per-model props URL used by Basalt
export function buildPropsURL(baseURL: string, modelID: string): string {
    return `${buildAPIURL(baseURL, LLAMA_CPP_PROPS_ENDPOINT)}?model=${encodeURIComponent(modelID)}`
}

// Fetch per-model props. Failures are non-fatal: the caller falls back to
// generic capabilities, architecture modalities, or OpenCode defaults.
export async function fetchLlamaCppProps(baseURL: string, modelID: string): Promise<LlamaCppProps | null> {
    try {
        const response = await fetch(buildPropsURL(baseURL, modelID), {
            method: "GET",
            headers: {
                "Content-Type": "application/json",
            },
            signal: AbortSignal.timeout(3000),
        })
        if (!response.ok) return null
        return (await response.json()) as LlamaCppProps
    } catch {
        return null
    }
}

// Fetch props for every Basalt model that still needs them. Requests run in
// parallel and individual failures are ignored.
export async function discoverLlamaCppProps(
    baseURL: string,
    models: LlamaCppModel[]
): Promise<Map<string, LlamaCppProps>> {
    const needed = models.filter(needsProps)
    const settled = await Promise.allSettled(
        needed.map(model => fetchLlamaCppProps(baseURL, model.id))
    )
    const props = new Map<string, LlamaCppProps>()
    settled.forEach((result, index) => {
        if (result.status !== 'fulfilled' || !result.value) return
        const model = needed[index]
        if (!propsMatchModel(result.value, model.id)) return
        props.set(model.id, result.value)
    })
    return props
}

// Get currently loaded/active models from llama.cpp (bypass cache)
export async function fetchLlamaCppModelsDirect(baseURL: string = DEFAULT_LLAMA_CPP_URL): Promise<string[]> {
    try {
        const url = buildAPIURL(baseURL)
        const response = await fetch(url, {
            method: "GET",
            signal: AbortSignal.timeout(3000),
        })
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}: ${response.statusText}`)
        }

        const data = (await response.json()) as LlamaCppModelsResponse
        return data.data?.map((model: LlamaCppModel) => model.id) || []
    } catch {
        return []
    }
}

// Auto-detect llama.cpp if not configured
export async function autoDetectLlamaCpp(): Promise<string | null> {
    const commonPorts = [1234, 8080, 11434]
    for (const port of commonPorts) {
        const baseURL = `http://127.0.0.1:${port}`
        const isHealthy = await checkLlamaCppHealth(baseURL)
        if (isHealthy) {
            return baseURL
        }
    }
    return null
}