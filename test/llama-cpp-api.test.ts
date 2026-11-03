import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {
    normalizeBaseURL,
    buildAPIURL,
    buildPropsURL,
    checkLlamaCppHealth,
    discoverLlamaCppModels,
    discoverLlamaCppProps,
    fetchLlamaCppModelsDirect,
    fetchLlamaCppProps,
    autoDetectLlamaCpp,
} from '../src/utils/llama-cpp-api'

const mockFetch = vi.fn()
global.fetch = mockFetch

beforeEach(() => {
    mockFetch.mockReset()
})

afterEach(() => {
    vi.restoreAllMocks()
})

describe('normalizeBaseURL', () => {
    it('should return default URL when called with no arguments', () => {
        expect(normalizeBaseURL()).toBe('http://127.0.0.1:1234')
    })

    it('should remove trailing slash', () => {
        expect(normalizeBaseURL('http://localhost:1234/')).toBe('http://localhost:1234')
        expect(normalizeBaseURL('http://localhost:1234///')).toBe('http://localhost:1234')
    })

    it('should remove /v1 suffix', () => {
        expect(normalizeBaseURL('http://localhost:1234/v1')).toBe('http://localhost:1234')
    })

    it('should remove trailing slash and /v1 suffix', () => {
        expect(normalizeBaseURL('http://localhost:1234/v1/')).toBe('http://localhost:1234')
    })

    it('should not alter a clean URL', () => {
        expect(normalizeBaseURL('http://localhost:1234')).toBe('http://localhost:1234')
    })
})

describe('buildAPIURL', () => {
    it('should build URL with default endpoint', () => {
        expect(buildAPIURL('http://localhost:1234')).toBe('http://localhost:1234/v1/models')
    })

    it('should normalize baseURL before building', () => {
        expect(buildAPIURL('http://localhost:1234/v1')).toBe('http://localhost:1234/v1/models')
    })

    it('should build URL with custom endpoint', () => {
        expect(buildAPIURL('http://localhost:1234', '/v1/chat/completions')).toBe(
            'http://localhost:1234/v1/chat/completions'
        )
    })
})

describe('buildPropsURL', () => {
    it('builds an encoded per-model props URL', () => {
        expect(buildPropsURL('http://localhost:1234', 'Inkling 2 Mini')).toBe(
            'http://localhost:1234/props?model=Inkling%202%20Mini'
        )
    })

    it('normalizes baseURL and encodes special characters', () => {
        expect(buildPropsURL('http://localhost:1234/v1/', 'org/model+a')).toBe(
            'http://localhost:1234/props?model=org%2Fmodel%2Ba'
        )
    })
})

describe('fetchLlamaCppProps', () => {
    it('returns parsed props', async () => {
        const payload = {
            model_alias: 'Qwen4-35B-A3B',
            chat_template_caps: {supports_tool_calls: true},
            modalities: {vision: true, video: true},
        }
        mockFetch.mockResolvedValue({ok: true, json: async () => payload})

        const result = await fetchLlamaCppProps('http://localhost:1234', 'Qwen4-35B-A3B')
        expect(result).toEqual(payload)
        expect(mockFetch).toHaveBeenCalledWith(
            'http://localhost:1234/props?model=Qwen4-35B-A3B',
            expect.objectContaining({method: 'GET'})
        )
    })

    it('returns null on HTTP error', async () => {
        mockFetch.mockResolvedValue({ok: false})
        expect(await fetchLlamaCppProps('http://localhost:1234', 'model')).toBeNull()
    })

    it('returns null on fetch error', async () => {
        mockFetch.mockRejectedValue(new Error('ECONNREFUSED'))
        expect(await fetchLlamaCppProps('http://localhost:1234', 'model')).toBeNull()
    })
})

describe('discoverLlamaCppProps', () => {
    it('only fetches models that need props', async () => {
        mockFetch.mockResolvedValue({
            ok: true,
            json: async () => ({model_alias: 'basalt-model', chat_template_caps: {supports_tool_calls: true}}),
        })
        const models = [
            {
                id: 'basalt-model', object: 'model', created: 1, owned_by: 'basalt',
                meta: {n_ctx: 400000}, architecture: {input_modalities: ['text']},
            },
            {
                id: 'configured-model', object: 'model', created: 1, owned_by: 'basalt',
                capabilities: {function_calling: true}, architecture: {input_modalities: ['text']},
            },
            {id: 'local-model', object: 'model', created: 1, owned_by: 'local'},
        ]

        const result = await discoverLlamaCppProps('http://localhost:1234', models)
        expect([...result.keys()]).toEqual(['basalt-model'])
        expect(mockFetch).toHaveBeenCalledTimes(1)
        expect(mockFetch).toHaveBeenCalledWith(
            'http://localhost:1234/props?model=basalt-model',
            expect.objectContaining({method: 'GET'})
        )
    })

    it('ignores failed requests and alias mismatches', async () => {
        mockFetch.mockImplementation(async (url: string) => {
            if (url.includes('failed')) throw new Error('boom')
            if (url.includes('mismatch')) {
                return {ok: true, json: async () => ({model_alias: 'other'})}
            }
            return {ok: true, json: async () => ({model_alias: 'ok'})}
        })
        const models = ['failed', 'mismatch', 'ok'].map(id => ({
            id, object: 'model', created: 1, owned_by: 'basalt',
        }))

        const result = await discoverLlamaCppProps('http://localhost:1234', models)
        expect([...result.keys()]).toEqual(['ok'])
        expect(result.get('ok')).toEqual({model_alias: 'ok'})
    })

    it('returns an empty map when no model needs props', async () => {
        const result = await discoverLlamaCppProps('http://localhost:1234', [
            {id: 'local', object: 'model', created: 1, owned_by: 'local'},
        ])
        expect(result.size).toBe(0)
        expect(mockFetch).not.toHaveBeenCalled()
    })
})

describe('checkLlamaCppHealth', () => {
    it('should return true when server responds ok', async () => {
        mockFetch.mockResolvedValue({ok: true})
        const result = await checkLlamaCppHealth('http://localhost:1234')
        expect(result).toBe(true)
        expect(mockFetch).toHaveBeenCalledWith(
            'http://localhost:1234/v1/models',
            expect.objectContaining({method: 'GET'})
        )
    })

    it('should return false when server responds not ok', async () => {
        mockFetch.mockResolvedValue({ok: false})
        const result = await checkLlamaCppHealth('http://localhost:1234')
        expect(result).toBe(false)
    })

    it('should return false on fetch error', async () => {
        mockFetch.mockRejectedValue(new Error('ECONNREFUSED'))
        const result = await checkLlamaCppHealth('http://localhost:1234')
        expect(result).toBe(false)
    })
})

describe('discoverLlamaCppModels', () => {
    it('should return models from API', async () => {
        const models = [
            {id: 'model-1', object: 'model', created: 1, owned_by: 'local'},
            {id: 'model-2', object: 'model', created: 2, owned_by: 'local'},
        ]
        mockFetch.mockResolvedValue({
            ok: true,
            json: async () => ({data: models}),
        })

        const result = await discoverLlamaCppModels('http://localhost:1234')
        expect(result).toEqual(models)
    })

    it('should return empty array when data is missing', async () => {
        mockFetch.mockResolvedValue({
            ok: true,
            json: async () => ({}),
        })

        const result = await discoverLlamaCppModels('http://localhost:1234')
        expect(result).toEqual([])
    })

    it('should return empty array when response is not ok', async () => {
        mockFetch.mockResolvedValue({ok: false})
        const result = await discoverLlamaCppModels('http://localhost:1234')
        expect(result).toEqual([])
    })

    it('should throw on fetch error', async () => {
        mockFetch.mockRejectedValue(new Error('network fail'))
        await expect(discoverLlamaCppModels('http://localhost:1234')).rejects.toThrow(
            'Failed to discover models'
        )
    })
})

describe('fetchLlamaCppModelsDirect', () => {
    it('should return model IDs from API', async () => {
        mockFetch.mockResolvedValue({
            ok: true,
            json: async () => ({
                data: [
                    {id: 'model-1', object: 'model', created: 1, owned_by: 'local'},
                    {id: 'model-2', object: 'model', created: 2, owned_by: 'local'},
                ],
            }),
        })

        const result = await fetchLlamaCppModelsDirect('http://localhost:1234')
        expect(result).toEqual(['model-1', 'model-2'])
    })

    it('should return empty array on HTTP error (caught internally)', async () => {
        mockFetch.mockResolvedValue({ok: false, status: 500, statusText: 'Server Error'})
        const result = await fetchLlamaCppModelsDirect('http://localhost:1234')
        expect(result).toEqual([])
    })

    it('should return empty array on fetch failure', async () => {
        mockFetch.mockRejectedValue(new Error('ECONNREFUSED'))
        const result = await fetchLlamaCppModelsDirect('http://localhost:1234')
        expect(result).toEqual([])
    })

    it('should return empty array when data is empty', async () => {
        mockFetch.mockResolvedValue({
            ok: true,
            json: async () => ({data: []}),
        })
        const result = await fetchLlamaCppModelsDirect('http://localhost:1234')
        expect(result).toEqual([])
    })
})

describe('autoDetectLlamaCpp', () => {
    it('should return first healthy URL', async () => {
        mockFetch
            .mockResolvedValueOnce({ok: true})  // port 1234
        const result = await autoDetectLlamaCpp()
        expect(result).toBe('http://127.0.0.1:1234')
    })

    it('should try port 8080 if 1234 is down', async () => {
        mockFetch
            .mockResolvedValueOnce({ok: false})  // port 1234
            .mockResolvedValueOnce({ok: true})   // port 8080
        const result = await autoDetectLlamaCpp()
        expect(result).toBe('http://127.0.0.1:8080')
    })

    it('should try port 11434 if others are down', async () => {
        mockFetch
            .mockResolvedValueOnce({ok: false})  // port 1234
            .mockResolvedValueOnce({ok: false})  // port 8080
            .mockResolvedValueOnce({ok: true})   // port 11434
        const result = await autoDetectLlamaCpp()
        expect(result).toBe('http://127.0.0.1:11434')
    })

    it('should return null if no server found', async () => {
        mockFetch.mockResolvedValue({ok: false})
        const result = await autoDetectLlamaCpp()
        expect(result).toBeNull()
    })

    it('should return null on fetch errors', async () => {
        mockFetch.mockRejectedValue(new Error('ECONNREFUSED'))
        const result = await autoDetectLlamaCpp()
        expect(result).toBeNull()
    })
})
