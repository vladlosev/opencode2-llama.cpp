import {describe, expect, it} from 'vitest'
import type {LlamaCppModel, LlamaCppProps} from '../src/types'
import {
    hasGenericToolCapability,
    isBasaltModel,
    needsProps,
    propsMatchModel,
    releasedMilliseconds,
    resolveBasaltInputModalities,
    resolveBasaltOutputModalities,
    resolveContextLimit,
    resolveOutputLimit,
    resolveToolsCapability,
} from '../src/utils/model-metadata'

function model(overrides: Partial<LlamaCppModel> = {}): LlamaCppModel {
    return {
        id: 'Qwen4-35B-A3B',
        object: 'model',
        created: 1796492239,
        owned_by: 'basalt',
        ...overrides,
    }
}

function props(overrides: Partial<LlamaCppProps> = {}): LlamaCppProps {
    return {
        model_alias: 'Qwen4-35B-A3B',
        chat_template_caps: {supports_tool_calls: true},
        modalities: {vision: false, video: false},
        ...overrides,
    }
}

describe('isBasaltModel', () => {
    it('only recognizes the ownership marker', () => {
        expect(isBasaltModel(model())).toBe(true)
        expect(isBasaltModel(model({owned_by: 'local'}))).toBe(false)
        expect(isBasaltModel(model({owned_by: 'custom'}))).toBe(false)
    })

    it('ignores other Basalt-looking fields', () => {
        expect(isBasaltModel(model({owned_by: 'local', meta: {n_ctx: 400000}}))).toBe(false)
    })
})

describe('resolveContextLimit', () => {
    it('prefers context_length then context_window', () => {
        expect(resolveContextLimit(model({context_length: 1000, context_window: 2000, meta: {n_ctx: 3000}}))).toBe(1000)
        expect(resolveContextLimit(model({context_window: 2000, meta: {n_ctx: 3000}}))).toBe(2000)
    })

    it('falls back to meta.n_ctx for Basalt only', () => {
        expect(resolveContextLimit(model({meta: {n_ctx: 400000}}))).toBe(400000)
        expect(resolveContextLimit(model({owned_by: 'local', meta: {n_ctx: 400000}}))).toBeUndefined()
    })

    it('ignores zero, negative, and missing values', () => {
        expect(resolveContextLimit(model({context_length: 0, context_window: -1, meta: {n_ctx: 0}}))).toBeUndefined()
    })
})

describe('resolveOutputLimit', () => {
    it('uses llama-swap metadata when present', () => {
        expect(resolveOutputLimit(model({meta: {llamaswap: {limit: {output: 65536}}}}))).toBe(65536)
    })

    it('does not derive an output limit from other fields', () => {
        expect(resolveOutputLimit(model({meta: {n_ctx: 400000}}))).toBeUndefined()
        expect(resolveOutputLimit(model())).toBeUndefined()
    })
})

describe('tool capability', () => {
    it('honors generic fields first', () => {
        expect(resolveToolsCapability(model({capabilities: {function_calling: true}}))).toBe(true)
        expect(resolveToolsCapability(model({capabilities: {function_calling: false}}))).toBe(false)
        expect(resolveToolsCapability(model({supported_parameters: ['tools']}))).toBe(true)
        expect(resolveToolsCapability(model({supported_parameters: ['temperature']}))).toBe(false)
    })

    it('combines generic fields with OR', () => {
        expect(resolveToolsCapability(model({
            capabilities: {function_calling: false},
            supported_parameters: ['tools'],
        }))).toBe(true)
        expect(resolveToolsCapability(model({
            capabilities: {function_calling: true},
            supported_parameters: [],
        }))).toBe(true)
    })

    it('ignores Basalt props when a generic value exists', () => {
        expect(resolveToolsCapability(
            model({capabilities: {function_calling: false}}),
            props({chat_template_caps: {supports_tool_calls: true}})
        )).toBe(false)
    })

    it('uses Basalt props as the fallback', () => {
        expect(resolveToolsCapability(model(), props({chat_template_caps: {supports_tool_calls: false}}))).toBe(false)
        expect(resolveToolsCapability(model(), props())).toBe(true)
    })

    it('defaults Basalt to true when props are unavailable', () => {
        expect(resolveToolsCapability(model())).toBe(true)
    })

    it('defaults non-Basalt to false when no generic value exists', () => {
        expect(resolveToolsCapability(model({owned_by: 'local'}))).toBe(false)
    })

    it('ignores props whose alias does not match the model', () => {
        expect(resolveToolsCapability(
            model(),
            props({model_alias: 'other', chat_template_caps: {supports_tool_calls: false}})
        )).toBe(true)
    })
})

describe('props fetching decisions', () => {
    it('only needs props for Basalt models', () => {
        expect(needsProps(model())).toBe(true)
        expect(needsProps(model({owned_by: 'local'}))).toBe(false)
    })

    it('skips props when generic tools and architecture are present', () => {
        expect(needsProps(model({
            capabilities: {function_calling: true},
            architecture: {input_modalities: ['text']},
        }))).toBe(false)
    })

    it('needs props when generic tools are missing', () => {
        expect(needsProps(model({architecture: {input_modalities: ['text']}}))).toBe(true)
    })

    it('needs props when architecture modalities are missing', () => {
        expect(needsProps(model({capabilities: {function_calling: true}}))).toBe(true)
    })

    it('matches absent or exact aliases', () => {
        expect(propsMatchModel(props({model_alias: undefined}), 'Qwen4-35B-A3B')).toBe(true)
        expect(propsMatchModel(props({model_alias: ''}), 'Qwen4-35B-A3B')).toBe(true)
        expect(propsMatchModel(props(), 'Qwen4-35B-A3B')).toBe(true)
        expect(propsMatchModel(props({model_alias: 'other'}), 'Qwen4-35B-A3B')).toBe(false)
    })

    it('reports whether a generic tool value exists', () => {
        expect(hasGenericToolCapability(model())).toBe(false)
        expect(hasGenericToolCapability(model({capabilities: {function_calling: false}}))).toBe(true)
        expect(hasGenericToolCapability(model({supported_parameters: []}))).toBe(true)
    })
})

describe('Basalt modalities', () => {
    it('treats architecture input modalities as authoritative', () => {
        expect(resolveBasaltInputModalities(
            model({architecture: {input_modalities: ['text', 'image', 'video']}}),
            props({modalities: {vision: false, video: false}})
        )).toEqual(['text', 'image', 'video'])
    })

    it('builds modalities from props when architecture is absent', () => {
        expect(resolveBasaltInputModalities(model(), props({modalities: {vision: true, video: true}})))
            .toEqual(['text', 'image', 'video'])
        expect(resolveBasaltInputModalities(model(), props({modalities: {vision: false, video: false}})))
            .toEqual(['text'])
    })

    it('falls back to capabilities.vision without props', () => {
        expect(resolveBasaltInputModalities(model({capabilities: {vision: true}}))).toEqual(['text', 'image'])
        expect(resolveBasaltInputModalities(model())).toEqual(['text'])
    })

    it('uses architecture output modalities with a text fallback', () => {
        expect(resolveBasaltOutputModalities(model({architecture: {output_modalities: ['text', 'audio']}})))
            .toEqual(['text', 'audio'])
        expect(resolveBasaltOutputModalities(model())).toEqual(['text'])
    })
})

describe('releasedMilliseconds', () => {
    it('converts seconds to milliseconds', () => {
        expect(releasedMilliseconds(1796492239)).toBe(1796492239000)
    })

    it('leaves millisecond values unchanged', () => {
        expect(releasedMilliseconds(1796492239000)).toBe(1796492239000)
    })

    it('truncates fractional values', () => {
        expect(releasedMilliseconds(1796492239.9)).toBe(1796492239900)
    })

    it('ignores missing, zero, negative, and non-finite values', () => {
        expect(releasedMilliseconds(undefined)).toBeUndefined()
        expect(releasedMilliseconds(0)).toBeUndefined()
        expect(releasedMilliseconds(-1)).toBeUndefined()
        expect(releasedMilliseconds(Number.NaN)).toBeUndefined()
        expect(releasedMilliseconds(Number.POSITIVE_INFINITY)).toBeUndefined()
        expect(releasedMilliseconds('1796492239')).toBeUndefined()
    })
})
