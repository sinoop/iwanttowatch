import type { Me, ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { api, copyToClipboard, errorMessage } from '../api'
import { Button, ErrorText, Field } from '../ui'

type BuiltInProvider = 'ollama' | 'gemini' | 'openai' | 'claude'
type Provider = string
type ToggleablePurpose = NonNullable<ServerSettings['llm']['disabled_purposes']>[number]
type PurposeModelMap = NonNullable<ServerSettings['llm']['purpose_models']>
type OpenAiEndpoint = NonNullable<ServerSettings['llm']['openai_endpoints']>[number]
type FeatureWeight = 'Light' | 'Medium' | 'Heavy'

const WEIGHT_STYLES: Record<FeatureWeight, string> = {
  Light: 'bg-emerald-500/15 text-emerald-300',
  Medium: 'bg-amber-500/15 text-amber-300',
  Heavy: 'bg-violet-500/15 text-violet-300',
}

const LIGHT_TOKEN_RE = /(?:^|[-/:_.])(flash-lite|lite|nano|mini|haiku|instant|tiny|micro|small)(?:$|[-/:_.])/
const HEAVY_TOKEN_RE =
  /(?:^|[-/:_.])(opus|sonnet|ultra|compound|gpt-5|gpt-4\.5|deepseek-r1|max|large|pro|o1|o3|o4)(?:$|[-/:_.])/
const PARAM_SIZE_RE = /(?:^|[^a-z0-9])e?(\d+(?:\.\d+)?)b(?:[^a-z0-9]|$)/

function classifyModelTier(modelId: string): FeatureWeight {
  const lowered = modelId.toLowerCase()
  if (lowered.includes('compound-mini')) return 'Medium'
  if (LIGHT_TOKEN_RE.test(lowered)) return 'Light'
  if (HEAVY_TOKEN_RE.test(lowered)) return 'Heavy'
  const match = PARAM_SIZE_RE.exec(lowered)
  if (match) {
    const billions = Number.parseFloat(match[1])
    if (billions <= 20) return 'Light'
    if (billions >= 70) return 'Heavy'
    return 'Medium'
  }
  return 'Medium'
}

function isOpenAiProvider(p: string): boolean {
  return p === 'openai' || p.startsWith('openai:')
}

function endpointOf(llm: ServerSettings['llm'], p: string): OpenAiEndpoint | undefined {
  return (llm.openai_endpoints ?? []).find((ep) => ep.id === p)
}

function modelsOfProvider(llm: ServerSettings['llm'], p: Provider): string[] {
  if (isOpenAiProvider(p)) {
    return endpointOf(llm, p)?.models ?? llm.openai_models ?? []
  }
  return (
    (p === 'ollama'
      ? llm.ollama_models
      : p === 'gemini'
        ? llm.gemini_models
        : llm.claude_models) ?? []
  )
}

function defaultModelOfProvider(llm: ServerSettings['llm'], p: Provider): string {
  if (isOpenAiProvider(p)) {
    const ep = endpointOf(llm, p)
    return ep?.model ?? llm.openai_model ?? llm.default_openai_model
  }
  return (
    (p === 'ollama'
      ? llm.ollama_model
      : p === 'gemini'
        ? llm.gemini_model || llm.default_gemini_model
        : llm.claude_model || llm.default_claude_model) ?? ''
  )
}

const PROVIDER_LABELS: Record<BuiltInProvider, string> = {
  ollama: 'Ollama (local)',
  gemini: 'Gemini (Google)',
  openai: 'OpenAI-compatible',
  claude: 'Claude (Anthropic)',
}

function providerLabel(llm: ServerSettings['llm'], p: Provider): string {
  if (isOpenAiProvider(p)) {
    return endpointOf(llm, p)?.name ?? PROVIDER_LABELS.openai
  }
  return PROVIDER_LABELS[p as BuiltInProvider] ?? p
}

function shortProviderLabel(llm: ServerSettings['llm'], p: Provider): string {
  if (isOpenAiProvider(p)) {
    return endpointOf(llm, p)?.name ?? 'OpenAI'
  }
  return (PROVIDER_LABELS[p as BuiltInProvider] ?? p).split(' ')[0]
}

function ordinal(index: number): string {
  const n = index + 1
  if (n % 100 >= 11 && n % 100 <= 13) return `${n}th`
  if (n % 10 === 1) return `${n}st`
  if (n % 10 === 2) return `${n}nd`
  if (n % 10 === 3) return `${n}rd`
  return `${n}th`
}

const AI_FEATURES: {
  id: ToggleablePurpose
  label: string
  weight: FeatureWeight
  description: string
  modelTip: string
}[] = [
  {
    id: 'why',
    label: 'Why this?',
    weight: 'Light',
    description: 'Personalized fit note explaining why a film matches your taste.',
    modelTip: 'Fast / small model — runs on movie open, so low latency matters most.',
  },
  {
    id: 'watchability',
    label: 'Family watchability',
    weight: 'Medium',
    description: 'Content advisories and family viewing score in movie popups.',
    modelTip: 'Fast model with reliable JSON — runs on movie open and benefits from good film knowledge.',
  },
  {
    id: 'reception',
    label: 'What people say',
    weight: 'Heavy',
    description:
      'Spoiler-free AI audience reception summary in movie popups (falls back to TMDb reviews when off).',
    modelTip: 'Web-grounded or mid-size model (e.g. Gemini or Ollama with web search) — uses web search and JSON.',
  },
  {
    id: 'themes',
    label: 'Themes note',
    weight: 'Light',
    description: 'Themes and values notes for child profiles.',
    modelTip: 'Fast / small model — short, cached summary; low cost and quick response.',
  },
  {
    id: 'remakes',
    label: 'Remakes',
    weight: 'Light',
    description: 'AI fallback for finding remakes and originals when Wikidata has none.',
    modelTip: 'Fast / mid-size model with broad film trivia — rarely called, needs accurate film facts.',
  },
  {
    id: 'clash',
    label: 'Opinion clash',
    weight: 'Light',
    description: 'Hypotheses when your rating differs sharply from IMDb.',
    modelTip: 'Fast or balanced model — occasional, short creative prompt.',
  },
  {
    id: 'ask',
    label: 'Ask',
    weight: 'Medium',
    description: 'Natural-language film search and feed questions.',
    modelTip: 'Balanced / fast-reasoning model — interactive, so balance smart film matching with speed.',
  },
  {
    id: 'suggestions',
    label: 'Feed ideas',
    weight: 'Heavy',
    description: 'AI review and extra film suggestions during feed builds.',
    modelTip: 'Strongest model — runs in the background on a large prompt, so quality beats speed.',
  },
  {
    id: 'persona',
    label: 'Taste summary',
    weight: 'Heavy',
    description: 'Written taste profile generated from your ratings.',
    modelTip: 'Strongest model — runs infrequently on your full taste profile; ideal for a Pro/Sonnet-class model.',
  },
  {
    id: 'moods',
    label: 'Mood tags',
    weight: 'Medium',
    description: 'Mood classification for films in your feed.',
    modelTip: 'Fast / cheap model with reliable JSON — high-volume background tagging.',
  },
]

const PURPOSES: Record<string, string> = {
  suggestions: 'Feed ideas',
  persona: 'Taste summary',
  themes: 'Themes note',
  watchability: 'Family watchability',
  reception: 'What people say',
  moods: 'Mood tags',
  why: 'Why this?',
  ask: 'Ask',
  clash: 'Opinion clash',
  remakes: 'Remakes',
  check: 'Held-out check',
  test: 'Settings test',
}

export function AiSettings({
  me,
  settings,
  subsection = 'models',
}: {
  me: Me
  settings: ServerSettings
  subsection?: string
}) {
  if (subsection === 'ai-activity') {
    return <LlmActivity />
  }
  if (subsection === 'features') {
    return (
      <div className="space-y-6">
        <AutoAnalyzeSection me={me} settings={settings} />
        <AiFeaturesSection me={me} settings={settings} />
      </div>
    )
  }
  return <LlmSection me={me} settings={settings} />
}

function LlmSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const llm = settings.llm
  const openAiEndpoints = llm.openai_endpoints ?? []
  const modelOf = (p: Provider) => {
    if (isOpenAiProvider(p)) return endpointOf(llm, p)?.model ?? ''
    return (p === 'ollama' ? llm.ollama_model : p === 'gemini' ? llm.gemini_model : llm.claude_model) ?? ''
  }
  const defaultModelOf = (p: Provider) =>
    p === 'gemini'
      ? llm.default_gemini_model
      : isOpenAiProvider(p)
        ? llm.default_openai_model
        : p === 'claude'
          ? llm.default_claude_model
          : ''
  const [provider, setProvider] = useState<BuiltInProvider>(() => {
    const unused = (['gemini', 'ollama', 'openai', 'claude'] as const).find((p) =>
      p === 'openai' ? !llm.order.some(isOpenAiProvider) : !llm.order.includes(p),
    )
    if (unused) return unused
    const first = llm.order[0]
    return first && isOpenAiProvider(first) ? 'openai' : ((first as BuiltInProvider) ?? 'gemini')
  })
  const [selectedOpenAiId, setSelectedOpenAiId] = useState<string>(
    () => openAiEndpoints[0]?.id ?? '__new__',
  )
  const activeOpenAi =
    provider === 'openai' && selectedOpenAiId !== '__new__'
      ? openAiEndpoints.find((ep) => ep.id === selectedOpenAiId)
      : undefined
  const activeProviderId: Provider =
    provider === 'openai' ? (activeOpenAi?.id ?? 'openai') : provider
  const isCreatingNewOpenAi = provider === 'openai' && !activeOpenAi

  const [ollamaUrl, setOllamaUrl] = useState(llm.ollama_url ?? '')
  const [ollamaSearchKey, setOllamaSearchKey] = useState('')
  const [clearOllamaSearchKey, setClearOllamaSearchKey] = useState(false)
  const [ollamaSearxngUrl, setOllamaSearxngUrl] = useState(llm.ollama_searxng_url ?? '')
  const [openaiName, setOpenaiName] = useState(activeOpenAi?.name ?? '')
  const [openaiUrl, setOpenaiUrl] = useState(activeOpenAi?.base_url ?? llm.default_openai_url)
  const [model, setModel] = useState(
    !isCreatingNewOpenAi && modelsOfProvider(llm, activeProviderId).length > 0
      ? ''
      : modelOf(activeProviderId),
  )
  const [geminiKey, setGeminiKey] = useState('')
  const [openaiKey, setOpenaiKey] = useState('')
  const [claudeKey, setClaudeKey] = useState('')
  const [fetchedModels, setFetchedModels] = useState<{ id: string; tier: FeatureWeight }[] | null>(
    null,
  )
  const [modelFilter, setModelFilter] = useState('')
  const [tierFilter, setTierFilter] = useState<'All' | FeatureWeight>('All')
  const saved = (data: ServerSettings) => {
    queryClient.setQueryData(['settings'], data)
    queryClient.invalidateQueries({ queryKey: ['persona'] })
  }
  const savedModels = isCreatingNewOpenAi ? [] : modelsOfProvider(llm, activeProviderId)
  const trimmedModel = model.trim()
  const isAddingNewModel =
    savedModels.length > 0 && trimmedModel.length > 0 && !savedModels.includes(trimmedModel)
  const save = useMutation({
    mutationFn: async () => {
      const effectiveModel = trimmedModel || (savedModels.length > 0 ? modelOf(activeProviderId) : '')
      const { data, error } = await api.PUT('/api/v1/settings/llm', {
        body: {
          provider: activeProviderId,
          model: effectiveModel || null,
          set_as_default: !isAddingNewModel,
          ollama_url: provider === 'ollama' ? ollamaUrl : null,
          ollama_web_search_api_key: provider === 'ollama' ? ollamaSearchKey || null : null,
          clear_ollama_web_search_api_key: provider === 'ollama' ? clearOllamaSearchKey : false,
          ollama_searxng_url: provider === 'ollama' ? ollamaSearxngUrl : null,
          gemini_api_key: provider === 'gemini' ? geminiKey || null : null,
          openai_name: provider === 'openai' ? openaiName.trim() || null : null,
          openai_base_url: provider === 'openai' ? openaiUrl || null : null,
          openai_api_key: provider === 'openai' ? openaiKey || null : null,
          create_new_openai: isCreatingNewOpenAi,
          claude_api_key: provider === 'claude' ? claudeKey || null : null,
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      saved(data)
      if (provider === 'openai' && isCreatingNewOpenAi) {
        const created = (data.llm.openai_endpoints ?? []).at(-1)
        if (created) {
          setSelectedOpenAiId(created.id)
          setOpenaiName(created.name)
          setOpenaiUrl(created.base_url)
        }
      }
      setModel('')
      setOllamaSearchKey('')
      setClearOllamaSearchKey(false)
      setGeminiKey('')
      setOpenaiKey('')
      setClaudeKey('')
    },
  })
  const change = useMutation({
    mutationFn: async (action: { order: Provider[] } | { remove: Provider }) => {
      const { data, error } =
        'order' in action
          ? await api.PUT('/api/v1/settings/llm/order', { body: { order: action.order } })
          : await api.DELETE('/api/v1/settings/llm/{provider}', { params: { path: { provider: action.remove } } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: saved,
  })
  const manageModel = useMutation({
    mutationFn: async (
      action: { setDefault: string } | { remove: string } | { deleteEndpoint: string },
    ) => {
      const { data, error } =
        'setDefault' in action
          ? await api.PUT('/api/v1/settings/llm/{provider}/default-model', {
              params: { path: { provider: activeProviderId } },
              body: { model: action.setDefault },
            })
          : 'remove' in action
            ? await api.DELETE('/api/v1/settings/llm/{provider}/models', {
                params: { path: { provider: activeProviderId }, query: { model: action.remove } },
              })
            : await api.DELETE('/api/v1/settings/llm/openai-endpoints/{endpoint_id}', {
                params: { path: { endpoint_id: action.deleteEndpoint } },
              })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data, action) => {
      saved(data)
      if ('deleteEndpoint' in action) {
        const nextEp = (data.llm.openai_endpoints ?? [])[0]
        setSelectedOpenAiId(nextEp?.id ?? '__new__')
        setOpenaiName(nextEp?.name ?? '')
        setOpenaiUrl(nextEp?.base_url ?? data.llm.default_openai_url)
        setOpenaiKey('')
        setModel('')
        setFetchedModels(null)
        setModelFilter('')
        setTierFilter('All')
      }
    },
  })
  const fetchModels = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/settings/llm/models/fetch', {
        body: {
          provider: activeProviderId,
          ollama_url: provider === 'ollama' ? ollamaUrl || null : null,
          gemini_api_key: provider === 'gemini' ? geminiKey || null : null,
          openai_base_url: provider === 'openai' ? openaiUrl || null : null,
          openai_api_key: provider === 'openai' ? openaiKey || null : null,
          create_new_openai: isCreatingNewOpenAi,
          claude_api_key: provider === 'claude' ? claudeKey || null : null,
        },
      })
      if (error) throw new Error(errorMessage(error))
      return (data.details && data.details.length > 0
        ? data.details
        : data.models.map((id) => ({ id, tier: 'Medium' as FeatureWeight })))
    },
    onSuccess: (models) => {
      setFetchedModels(models)
      setModelFilter('')
      setTierFilter('All')
    },
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    save.mutate()
  }
  const selectOpenAiEndpoint = (id: string) => {
    setSelectedOpenAiId(id)
    const ep = openAiEndpoints.find((item) => item.id === id)
    if (ep) {
      setOpenaiName(ep.name)
      setOpenaiUrl(ep.base_url)
      setModel(ep.models && ep.models.length > 0 ? '' : (ep.model ?? ''))
    } else {
      setOpenaiName('')
      setOpenaiUrl(llm.default_openai_url)
      setModel('')
    }
    setOpenaiKey('')
    setFetchedModels(null)
    setModelFilter('')
    setTierFilter('All')
    save.reset()
    manageModel.reset()
    fetchModels.reset()
  }
  const choose = (value: BuiltInProvider) => {
    setProvider(value)
    if (value === 'openai') {
      const target =
        openAiEndpoints.find((ep) => ep.id === selectedOpenAiId) ?? openAiEndpoints[0]
      if (target) {
        setSelectedOpenAiId(target.id)
        setOpenaiName(target.name)
        setOpenaiUrl(target.base_url)
        setModel(target.models && target.models.length > 0 ? '' : (target.model ?? ''))
      } else {
        setSelectedOpenAiId('__new__')
        setOpenaiName('')
        setOpenaiUrl(llm.default_openai_url)
        setModel('')
      }
      setOpenaiKey('')
    } else {
      setModel(modelsOfProvider(llm, value).length > 0 ? '' : modelOf(value))
    }
    setFetchedModels(null)
    setModelFilter('')
    setTierFilter('All')
    save.reset()
    manageModel.reset()
    fetchModels.reset()
  }
  const inUse = !isCreatingNewOpenAi && llm.order.includes(activeProviderId)
  const savedOpenaiUrl = (activeOpenAi?.base_url ?? '').trim().replace(/\/+$/, '')
  const currentOpenaiUrl = openaiUrl.trim().replace(/\/+$/, '')
  const isOpenRouter = currentOpenaiUrl.toLowerCase().includes('openrouter.ai')
  const openaiKeySavedForUrl =
    Boolean(activeOpenAi?.configured) && currentOpenaiUrl === savedOpenaiUrl
  const openaiDefaultModel = isOpenRouter ? 'openrouter/free' : llm.default_openai_model

  return (
    <section className="rounded-xl border border-white/10 p-5">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold text-white">AI models</h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs ${
            llm.order.length > 0 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/60'
          }`}
        >
          {llm.order.length === 0 ? 'Off' : llm.order.map((p) => shortProviderLabel(llm, p)).join(' → ')}
        </span>
      </div>
      <p className="mt-2 text-sm text-white/60">
        Optional. An LLM sums up each user’s taste on their My Profile page, reviews the top of each feed with what
        they liked or disliked about films, suggests a few films of its own, picks mood tags, and answers “Why
        this?”. Recommendations work without it.
      </p>
      {me.is_admin ? (
        <>
          {llm.order.length > 0 && (
            <div className="mt-4">
              <h3 className="text-sm font-medium text-white/80">Order</h3>
              <ol className="mt-2 space-y-2">
                {llm.order.map((p, n) => (
                  <li key={p} className="flex items-center gap-3 rounded-lg border border-white/10 px-3 py-2 text-sm">
                    <span className="w-8 text-xs text-white/45">{ordinal(n)}</span>
                    <span className="flex-1 text-white">
                      {providerLabel(llm, p)} <span className="text-white/45">· {modelOf(p) || defaultModelOf(p)}</span>
                      {modelsOfProvider(llm, p).length > 1 && (
                        <span className="ml-2 rounded bg-white/10 px-1.5 py-0.5 text-xs text-white/65">
                          +{modelsOfProvider(llm, p).length - 1} more
                        </span>
                      )}
                      {p === 'ollama' && (llm.ollama_searxng_url || llm.ollama_web_search_configured) && (
                        <span className="ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5 text-xs text-emerald-300">
                          web search
                        </span>
                      )}
                    </span>
                    {llm.order.length > 1 && n > 0 && (
                      <button
                        type="button"
                        aria-label={`Move ${providerLabel(llm, p)} up`}
                        title="Move up"
                        disabled={change.isPending}
                        onClick={() => {
                          const next = [...llm.order]
                          ;[next[n - 1], next[n]] = [next[n], next[n - 1]]
                          change.mutate({ order: next })
                        }}
                        className="rounded px-2 py-0.5 text-white/60 hover:bg-white/10 hover:text-white disabled:opacity-40"
                      >
                        ↑
                      </button>
                    )}
                    {llm.order.length > 1 && n < llm.order.length - 1 && (
                      <button
                        type="button"
                        aria-label={`Move ${providerLabel(llm, p)} down`}
                        title="Move down"
                        disabled={change.isPending}
                        onClick={() => {
                          const next = [...llm.order]
                          ;[next[n], next[n + 1]] = [next[n + 1], next[n]]
                          change.mutate({ order: next })
                        }}
                        className="rounded px-2 py-0.5 text-white/60 hover:bg-white/10 hover:text-white disabled:opacity-40"
                      >
                        ↓
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={change.isPending}
                      onClick={() => change.mutate({ remove: p })}
                      className="rounded px-2 py-0.5 text-xs text-white/60 hover:bg-white/10 hover:text-white disabled:opacity-40"
                    >
                      Turn off
                    </button>
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-xs text-white/45">
                {llm.order.length > 1
                  ? 'The first is always asked first. If it fails, for example at Gemini’s free daily limit or with Ollama switched off, the second answers.'
                  : 'Set up the other provider too and it answers whenever this one fails.'}
              </p>
              {change.error && <ErrorText>{change.error.message}</ErrorText>}
            </div>
          )}
          <form onSubmit={submit} className="mt-5 space-y-4">
            <h3 className="text-sm font-medium text-white/80">Set up a provider</h3>
            <div role="radiogroup" aria-label="LLM provider" className="flex flex-wrap gap-2">
              {(['ollama', 'gemini', 'openai', 'claude'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={provider === p}
                  onClick={() => choose(p)}
                  className={`rounded-full border px-3 py-1 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-accent/60 focus-visible:outline-none ${
                    provider === p
                      ? 'border-accent bg-accent/15 text-accent-strong'
                      : 'border-white/10 text-white/65 hover:border-white/25 hover:text-white'
                  }`}
                >
                  {PROVIDER_LABELS[p]}
                  {(p === 'openai' ? llm.order.some(isOpenAiProvider) : llm.order.includes(p)) && (
                    <span className="ml-1.5 text-xs opacity-60">
                      {p === 'openai' && llm.order.filter(isOpenAiProvider).length > 1
                        ? `${llm.order.filter(isOpenAiProvider).length} in use`
                        : 'in use'}
                    </span>
                  )}
                </button>
              ))}
            </div>
            {provider === 'ollama' && (
              <>
                <p className="text-sm text-white/55">
                  Runs on your own hardware; nothing leaves your network. Install{' '}
                  <a className="text-accent underline-offset-2 hover:underline" href="https://ollama.com" target="_blank" rel="noreferrer">
                    Ollama
                  </a>{' '}
                  and pull a model first, for example <code className="text-white/80">ollama pull llama3.2:3b</code> or{' '}
                  <code className="text-white/80">ollama pull gemma4</code>.
                </p>
                <Field
                  label="Ollama URL"
                  placeholder="http://192.168.1.10:11434"
                  value={ollamaUrl}
                  onChange={(e) => setOllamaUrl(e.target.value)}
                  required
                />
                <Field
                  label={savedModels.length > 0 ? 'Add model' : 'Model'}
                  placeholder="gemma4"
                  hint={
                    savedModels.length > 0
                      ? 'Enter another pulled Ollama model to add it, or leave blank to update connection settings.'
                      : undefined
                  }
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  required={savedModels.length === 0}
                />
                <Field
                  label="SearXNG URL (optional web search)"
                  placeholder="http://192.168.1.10:8080"
                  hint="Self-hosted SearXNG instance with JSON format enabled. Used first when a tool-calling model (such as gemma4) searches the web."
                  value={ollamaSearxngUrl}
                  onChange={(e) => setOllamaSearxngUrl(e.target.value)}
                />
                <Field
                  label="Ollama Web Search API key (optional)"
                  type="password"
                  autoComplete="off"
                  placeholder={llm.ollama_web_search_configured ? 'Saved; leave blank to keep it' : ''}
                  hint="Free API key from ollama.com/settings/keys for https://ollama.com/api/web_search. Used when SearXNG is not set or unreachable."
                  value={ollamaSearchKey}
                  onChange={(e) => {
                    setOllamaSearchKey(e.target.value)
                    if (e.target.value) setClearOllamaSearchKey(false)
                  }}
                />
                {llm.ollama_web_search_configured && !ollamaSearchKey && (
                  <label className="flex items-center gap-2 text-xs text-white/65">
                    <input
                      type="checkbox"
                      checked={clearOllamaSearchKey}
                      onChange={(e) => setClearOllamaSearchKey(e.target.checked)}
                      className="rounded border-white/20 bg-black/30"
                    />
                    Remove saved Ollama Web Search API key on save
                  </label>
                )}
              </>
            )}
            {provider === 'gemini' && (
              <>
                <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
                  Gemini sends a summary of each user’s ratings (film titles, genres, languages, and
                  favourite filmmakers) to Google. On Google’s free tier, Google may use this data to
                  improve its products.
                </p>
                <Field
                  label="Gemini API key"
                  type="password"
                  autoComplete="off"
                  placeholder={llm.gemini_configured ? 'Saved; leave blank to keep it' : ''}
                  hint="Create one at aistudio.google.com/apikey."
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  required={!llm.gemini_configured}
                />
                <Field
                  label={savedModels.length > 0 ? 'Add model' : 'Model'}
                  placeholder={llm.default_gemini_model}
                  hint={
                    savedModels.length > 0
                      ? 'Enter another Gemini model ID (for example gemini-2.5-pro) to add it, or leave blank to update the API key.'
                      : `Leave blank to use ${llm.default_gemini_model}, which follows Google’s current Flash model.`
                  }
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </>
            )}
            {provider === 'openai' && (
              <>
                <p className="text-sm text-white/55">
                  Works with OpenAI, Groq (free tier), OpenRouter (free models), Mistral, or a local LM Studio server.
                  You can save multiple endpoints with different URLs and API keys.
                </p>
                {openAiEndpoints.length > 0 && (
                  <div className="space-y-1.5">
                    <p className="text-xs font-medium text-white/65">Saved endpoints</p>
                    <div className="flex flex-wrap gap-2">
                      {openAiEndpoints.map((ep) => {
                        const selected = !isCreatingNewOpenAi && activeOpenAi?.id === ep.id
                        return (
                          <button
                            key={ep.id}
                            type="button"
                            onClick={() => selectOpenAiEndpoint(ep.id)}
                            className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                              selected
                                ? 'border-accent bg-accent/15 text-accent-strong'
                                : 'border-white/10 text-white/70 hover:border-white/25 hover:text-white'
                            }`}
                          >
                            {ep.name}
                            {llm.order.includes(ep.id) && (
                              <span className="ml-1.5 opacity-60">in use</span>
                            )}
                          </button>
                        )
                      })}
                      <button
                        type="button"
                        onClick={() => selectOpenAiEndpoint('__new__')}
                        className={`rounded-lg border border-dashed px-2.5 py-1 text-xs transition-colors ${
                          isCreatingNewOpenAi
                            ? 'border-accent bg-accent/15 text-accent-strong'
                            : 'border-white/20 text-white/65 hover:border-white/35 hover:text-white'
                        }`}
                      >
                        + Add endpoint
                      </button>
                    </div>
                  </div>
                )}
                <Field
                  label="Name (optional)"
                  placeholder={isOpenRouter ? 'OpenRouter' : 'Groq, OpenAI, LM Studio…'}
                  hint="Friendly label shown in the order list and AI features. Leave blank to derive from the URL."
                  value={openaiName}
                  onChange={(e) => setOpenaiName(e.target.value)}
                />
                <Field
                  label="Base URL"
                  placeholder={llm.default_openai_url}
                  hint={`Default: ${llm.default_openai_url}. For Groq use https://api.groq.com/openai/v1; for OpenRouter use https://openrouter.ai/api/v1.`}
                  value={openaiUrl}
                  onChange={(e) => setOpenaiUrl(e.target.value)}
                />
                <Field
                  label="API key"
                  type="password"
                  autoComplete="off"
                  placeholder={openaiKeySavedForUrl ? 'Saved; leave blank to keep it' : isOpenRouter ? 'sk-or-v1-…' : ''}
                  hint={isOpenRouter ? 'Create a key (starts with sk-or-) at openrouter.ai/settings/keys.' : undefined}
                  value={openaiKey}
                  onChange={(e) => setOpenaiKey(e.target.value)}
                  required={!openaiKeySavedForUrl}
                />
                <Field
                  label={savedModels.length > 0 ? 'Add model' : 'Model'}
                  placeholder={openaiDefaultModel}
                  hint={
                    savedModels.length > 0
                      ? 'Enter another model ID to add it for this endpoint, or leave blank to update connection settings.'
                      : isOpenRouter
                        ? 'Leave blank to use openrouter/free, or enter an OpenRouter model ID such as google/gemma-3-27b-it:free or openai/gpt-4o-mini.'
                        : `Leave blank to use ${llm.default_openai_model}.`
                  }
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </>
            )}
            {provider === 'claude' && (
              <>
                <p className="text-sm text-white/55">
                  Uses Anthropic’s Claude Messages API.
                </p>
                <Field
                  label="Anthropic API key"
                  type="password"
                  autoComplete="off"
                  placeholder={llm.claude_configured ? 'Saved; leave blank to keep it' : ''}
                  hint="Create one at console.anthropic.com."
                  value={claudeKey}
                  onChange={(e) => setClaudeKey(e.target.value)}
                  required={!llm.claude_configured}
                />
                <Field
                  label={savedModels.length > 0 ? 'Add model' : 'Model'}
                  placeholder={llm.default_claude_model}
                  hint={
                    savedModels.length > 0
                      ? 'Enter another Claude model ID to add it, or leave blank to update the API key.'
                      : `Leave blank to use ${llm.default_claude_model}.`
                  }
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </>
            )}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={fetchModels.isPending}
                  onClick={() => fetchModels.mutate()}
                  className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white/80 hover:border-white/30 hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  {fetchModels.isPending
                    ? 'Fetching models…'
                    : fetchedModels
                      ? 'Refresh models'
                      : 'Fetch available models'}
                </button>
                {fetchedModels && (
                  <span className="text-xs text-white/50">
                    {fetchedModels.length === 0
                      ? 'No chat models returned.'
                      : `${fetchedModels.length} available — pick one to fill the Model box`}
                  </span>
                )}
              </div>
              {fetchModels.error && <ErrorText>{fetchModels.error.message}</ErrorText>}
              {fetchedModels && fetchedModels.length > 0 && (() => {
                const q = modelFilter.trim().toLowerCase()
                const visible = fetchedModels.filter((item) => {
                  if (tierFilter !== 'All' && item.tier !== tierFilter) return false
                  if (q && !item.id.toLowerCase().includes(q)) return false
                  return true
                })
                return (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {fetchedModels.length > 8 && (
                        <input
                          type="search"
                          aria-label="Filter fetched models"
                          placeholder={`Filter ${fetchedModels.length} models…`}
                          value={modelFilter}
                          onChange={(e) => setModelFilter(e.target.value)}
                          className="w-48 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1 text-xs text-white placeholder:text-white/35 focus:border-accent focus:outline-none"
                        />
                      )}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(['All', 'Light', 'Medium', 'Heavy'] as const).map((tier) => {
                          const active = tierFilter === tier
                          const pillClass =
                            tier === 'All'
                              ? active
                                ? 'border-accent bg-accent/15 text-accent-strong'
                                : 'border-white/10 text-white/60 hover:border-white/25 hover:text-white'
                              : active
                                ? `border-transparent ${WEIGHT_STYLES[tier]} ring-1 ring-white/30`
                                : `border-white/10 ${WEIGHT_STYLES[tier]} opacity-65 hover:opacity-100`
                          return (
                            <button
                              key={tier}
                              type="button"
                              onClick={() => setTierFilter(tier)}
                              className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-opacity ${pillClass}`}
                            >
                              {tier}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                    <div className="max-h-56 divide-y divide-white/5 overflow-y-auto rounded-lg border border-white/10 bg-black/30">
                      {visible.length === 0 ? (
                        <p className="px-3 py-2 text-xs text-white/45">No matching models.</p>
                      ) : (
                        visible.map((item) => {
                          const isSelected = model === item.id
                          const isSaved = savedModels.includes(item.id)
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => setModel(item.id)}
                              className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${
                                isSelected
                                  ? 'bg-accent/15 text-white'
                                  : 'text-white/80 hover:bg-white/5 hover:text-white'
                              }`}
                            >
                              <span className="truncate font-mono">{item.id}</span>
                              <span className="flex shrink-0 items-center gap-1.5">
                                {isSaved && (
                                  <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-white/60">
                                    saved
                                  </span>
                                )}
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${WEIGHT_STYLES[item.tier]}`}
                                >
                                  {item.tier}
                                </span>
                              </span>
                            </button>
                          )
                        })
                      )}
                    </div>
                  </div>
                )
              })()}
            </div>
            {savedModels.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-white/65">Saved models</p>
                <div className="flex flex-wrap gap-2">
                  {savedModels.map((m) => {
                    const isDefault = m === (modelOf(activeProviderId) || defaultModelOf(activeProviderId))
                    const canRemove = savedModels.length > 1 || !inUse
                    return (
                      <div
                        key={m}
                        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                          isDefault
                            ? 'border-accent/40 bg-accent/10 text-white'
                            : 'border-white/10 bg-white/5 text-white/80'
                        }`}
                      >
                        <span className="font-mono">{m}</span>
                        {isDefault ? (
                          <span className="rounded bg-accent/20 px-1.5 py-0.5 text-[10px] font-medium text-accent-strong">
                            default
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={manageModel.isPending}
                            onClick={() => manageModel.mutate({ setDefault: m })}
                            className="rounded px-1.5 py-0.5 text-[11px] text-white/55 hover:bg-white/10 hover:text-white disabled:opacity-40"
                          >
                            Set default
                          </button>
                        )}
                        {canRemove && (
                          <button
                            type="button"
                            aria-label={`Remove ${m}`}
                            title={`Remove ${m}`}
                            disabled={manageModel.isPending}
                            onClick={() => manageModel.mutate({ remove: m })}
                            className="rounded px-1 text-white/50 hover:bg-white/10 hover:text-red-300 disabled:opacity-40"
                          >
                            ×
                          </button>
                        )}
                      </div>
                    )
                  })}
                </div>
                {manageModel.error && <ErrorText>{manageModel.error.message}</ErrorText>}
              </div>
            )}
            {save.error && <ErrorText>{save.error.message}</ErrorText>}
            {save.isSuccess && <p className="text-sm text-emerald-300">Test prompt answered; settings saved.</p>}
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" disabled={save.isPending}>
                {save.isPending
                  ? 'Testing…'
                  : isAddingNewModel
                    ? 'Test and add model'
                    : inUse
                      ? 'Test and save'
                      : 'Test and add'}
              </Button>
              {activeOpenAi && (
                <button
                  type="button"
                  disabled={manageModel.isPending}
                  onClick={() => manageModel.mutate({ deleteEndpoint: activeOpenAi.id })}
                  className="rounded-lg border border-white/10 px-3 py-2 text-xs text-white/60 hover:border-red-400/40 hover:text-red-300 disabled:opacity-40"
                >
                  Delete endpoint
                </button>
              )}
            </div>
          </form>
        </>
      ) : (
        <p className="mt-4 text-sm text-white/50">Only an admin can change this.</p>
      )}
    </section>
  )
}

function AutoAnalyzeSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: async (enabled: boolean) => {
      const { data, error } = await api.PUT('/api/v1/settings/llm/auto-analyze', {
        body: { enabled },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
    },
  })
  const enabled = save.isPending ? save.variables : settings.ai_auto_analyze

  return (
    <section className="rounded-xl border border-white/10 p-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h2 className="font-semibold text-white">Auto-analyze movies on open</h2>
          <p className="mt-1 text-sm text-white/60">
            Automatically run AI analysis when clicking a movie poster if that film has not been analyzed yet,
            populating both its details fit note and Family Watchability scores.
          </p>
        </div>
        {me.is_admin ? (
          <label className="relative inline-flex shrink-0 cursor-pointer items-center">
            <input
              type="checkbox"
              aria-label="Auto-analyze movies on open"
              checked={enabled}
              onChange={(e) => save.mutate(e.target.checked)}
              disabled={save.isPending}
              className="peer sr-only"
            />
            <div className="h-6 w-11 rounded-full bg-white/10 peer-checked:bg-accent peer-focus:ring-2 peer-focus:ring-accent/40 after:absolute after:top-0.5 after:left-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:after:translate-x-full peer-checked:after:border-white" />
          </label>
        ) : (
          <span
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${
              enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/60'
            }`}
          >
            {enabled ? 'On' : 'Off'}
          </span>
        )}
      </div>
      {settings.llm.order.length === 0 && (
        <p className="mt-3 text-xs text-amber-300/80">
          Configure an AI provider in{' '}
          <Link to="/settings/ai/models" className="text-amber-200 underline underline-offset-2 hover:text-amber-100">
            AI Models
          </Link>{' '}
          before automatic analysis can run.
        </p>
      )}
      {!me.is_admin && <p className="mt-3 text-sm text-white/50">Only an admin can change this.</p>}
      {save.error && (
        <div className="mt-3">
          <ErrorText>{save.error.message}</ErrorText>
        </div>
      )}
    </section>
  )
}

function AiFeaturesSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const llm = settings.llm
  const save = useMutation({
    mutationFn: async (body: {
      disabled_purposes?: ToggleablePurpose[]
      purpose_models?: Record<string, { provider: Provider; model: string } | null>
    }) => {
      const { data, error } = await api.PUT('/api/v1/settings/llm/purposes', { body })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
    },
  })
  const disabledList =
    save.isPending && save.variables.disabled_purposes !== undefined
      ? save.variables.disabled_purposes
      : (llm.disabled_purposes ?? [])
  const disabledSet = new Set(disabledList)
  const purposeModels: PurposeModelMap =
    save.isPending && save.variables.purpose_models !== undefined
      ? (Object.fromEntries(
          Object.entries(save.variables.purpose_models).filter(([, v]) => v !== null),
        ) as PurposeModelMap)
      : (llm.purpose_models ?? {})

  const modelOptions = llm.order.flatMap((p) => {
    const list = modelsOfProvider(llm, p)
    const effective = list.length > 0 ? list : [defaultModelOfProvider(llm, p)].filter(Boolean)
    return effective.map((m) => ({
      key: `${p}::${m}`,
      provider: p,
      model: m,
      label: `${shortProviderLabel(llm, p)} · ${m}`,
      tier: classifyModelTier(m),
    }))
  })

  const toggle = (purpose: ToggleablePurpose, enabled: boolean) => {
    const next = new Set(disabledSet)
    if (enabled) next.delete(purpose)
    else next.add(purpose)
    save.mutate({ disabled_purposes: [...next] })
  }

  const selectModel = (purpose: ToggleablePurpose, key: string) => {
    const next: Record<string, { provider: Provider; model: string } | null> = { ...purposeModels }
    if (!key) {
      delete next[purpose]
    } else {
      const sep = key.indexOf('::')
      const provider = key.slice(0, sep) as Provider
      const model = key.slice(sep + 2)
      next[purpose] = { provider, model }
    }
    save.mutate({ purpose_models: next })
  }

  return (
    <section className="rounded-xl border border-white/10 p-5">
      <div>
        <h2 className="font-semibold text-white">AI features</h2>
        <p className="mt-1 text-sm text-white/60">
          Turn individual AI calls on or off and optionally pick a specific configured model for each feature.
          Disabling slow or failing features prevents them from running automatically or blocking movie popups.
        </p>
      </div>
      <div className="mt-4 divide-y divide-white/10">
        {AI_FEATURES.map((feature) => {
          const enabled = !disabledSet.has(feature.id)
          const override = purposeModels[feature.id]
          const overrideKey = override ? `${override.provider}::${override.model}` : ''
          const overrideMissing =
            override !== undefined && !modelOptions.some((option) => option.key === overrideKey)
          return (
            <div
              key={feature.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0 sm:flex-nowrap"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium text-white">{feature.label}</p>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${WEIGHT_STYLES[feature.weight]}`}
                  >
                    {feature.weight}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-white/55">{feature.description}</p>
                <p className="mt-1 text-[11px] text-white/40">
                  <span className="text-white/55">Suggested model:</span> {feature.modelTip}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                {me.is_admin ? (
                  <>
                    {(modelOptions.length > 0 || override) && (
                      <ModelPickerDropdown
                        ariaLabel={`Model for ${feature.label}`}
                        value={overrideKey}
                        options={[
                          ...(overrideMissing && override
                            ? [
                                {
                                  key: overrideKey,
                                  label: `${shortProviderLabel(llm, override.provider)} · ${override.model} (inactive)`,
                                  tier: classifyModelTier(override.model),
                                },
                              ]
                            : []),
                          ...modelOptions,
                        ]}
                        onChange={(key) => selectModel(feature.id, key)}
                        disabled={!enabled || save.isPending}
                      />
                    )}
                    <label className="relative inline-flex shrink-0 cursor-pointer items-center">
                      <input
                        type="checkbox"
                        aria-label={feature.label}
                        checked={enabled}
                        onChange={(e) => toggle(feature.id, e.target.checked)}
                        disabled={save.isPending}
                        className="peer sr-only"
                      />
                      <div className="h-6 w-11 rounded-full bg-white/10 peer-checked:bg-accent peer-focus:ring-2 peer-focus:ring-accent/40 after:absolute after:top-0.5 after:left-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:after:translate-x-full peer-checked:after:border-white" />
                    </label>
                  </>
                ) : (
                  <>
                    {enabled && override && (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-0.5 text-xs text-white/70">
                        <span>
                          {shortProviderLabel(llm, override.provider)} · {override.model}
                        </span>
                        <span
                          className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${WEIGHT_STYLES[classifyModelTier(override.model)]}`}
                        >
                          {classifyModelTier(override.model)}
                        </span>
                      </span>
                    )}
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${
                        enabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/60'
                      }`}
                    >
                      {enabled ? 'On' : 'Off'}
                    </span>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
      {!me.is_admin && <p className="mt-3 text-sm text-white/50">Only an admin can change this.</p>}
      {save.error && (
        <div className="mt-3">
          <ErrorText>{save.error.message}</ErrorText>
        </div>
      )}
    </section>
  )
}

function ModelPickerDropdown({
  ariaLabel,
  value,
  options,
  onChange,
  disabled,
}: {
  ariaLabel: string
  value: string
  options: { key: string; label: string; tier: FeatureWeight }[]
  onChange: (key: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const selected = options.find((o) => o.key === value)

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="flex max-w-72 items-center gap-2 rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-white/85 hover:border-white/25 focus:border-accent focus:outline-none disabled:opacity-40"
      >
        <span className="truncate">{selected ? selected.label : 'Default (follow order)'}</span>
        {selected && (
          <span
            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${WEIGHT_STYLES[selected.tier]}`}
          >
            {selected.tier}
          </span>
        )}
        <span className="ml-auto shrink-0 text-[10px] text-white/45">▾</span>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={ariaLabel}
          className="absolute right-0 z-30 mt-1 max-h-72 min-w-72 overflow-y-auto rounded-lg border border-white/15 bg-zinc-950/95 p-1 shadow-xl backdrop-blur"
        >
          <button
            type="button"
            role="option"
            aria-selected={value === ''}
            onClick={() => {
              setOpen(false)
              if (value !== '') onChange('')
            }}
            className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
              value === '' ? 'bg-accent/15 text-white' : 'text-white/80 hover:bg-white/10 hover:text-white'
            }`}
          >
            <span>Default (follow order)</span>
          </button>
          {options.map((option) => {
            const isSelected = option.key === value
            return (
              <button
                key={option.key}
                type="button"
                role="option"
                aria-selected={isSelected}
                onClick={() => {
                  setOpen(false)
                  if (option.key !== value) onChange(option.key)
                }}
                className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors ${
                  isSelected
                    ? 'bg-accent/15 text-white'
                    : 'text-white/80 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="truncate">{option.label}</span>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${WEIGHT_STYLES[option.tier]}`}
                >
                  {option.tier}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function LlmActivity() {
  const [page, setPage] = useState(1)
  const activity = useQuery({
    queryKey: ['llm-calls', page],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/settings/llm/calls', {
        params: { query: { page, limit: 10 } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    placeholderData: (previous) => previous,
  })
  const data = activity.data
  const currentPage = data?.page ?? page
  const totalPages = data?.total_pages ?? 1

  return (
    <section className="rounded-xl border border-white/10 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold text-white">AI activity</h2>
        <Button
          variant="ghost"
          className="border border-white/10 px-2.5 py-1 text-xs"
          onClick={() => activity.refetch()}
          disabled={activity.isFetching}
        >
          Refresh
        </Button>
      </div>
      <p className="mt-2 text-sm text-white/60">
        Every request iWantToWatch sent to the AI in the last 24 hours, with the exact prompt and reply.
      </p>
      {activity.error && (
        <div className="mt-3">
          <ErrorText>{activity.error.message}</ErrorText>
        </div>
      )}
      {data && (
        <>
          <p className="mt-4 text-sm" aria-label="AI call counts">
            <span className="font-medium text-white">{data.last_hour}</span>
            <span className="text-white/60"> in the last hour · </span>
            <span className="font-medium text-white">{data.last_day}</span>
            <span className="text-white/60"> in the last day</span>
            {data.failed_last_day > 0 && (
              <span className="text-red-300"> · {data.failed_last_day} failed</span>
            )}
          </p>
          {data.calls.length === 0 ? (
            <p className="mt-3 text-sm text-white/50">No AI calls in the last 24 hours.</p>
          ) : (
            <>
              <ul className="mt-3 divide-y divide-white/10 border-y border-white/10">
                {data.calls.map((call) => (
                  <li key={call.id}>
                    <details className="group py-2.5 text-sm">
                      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-white/45 tabular-nums">
                          {new Date(call.created_at).toLocaleString(undefined, {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <span className="font-medium text-white">{PURPOSES[call.purpose] ?? call.purpose}</span>
                        {call.user && <span className="text-white/60">for {call.user}</span>}
                        <span className="text-white/45">{call.model}</span>
                        <span className="text-white/45 tabular-nums">{(call.duration_ms / 1000).toFixed(1)} s</span>
                        <span
                          className={`ml-auto rounded px-1.5 py-0.5 text-xs ${
                            call.error ? 'bg-red-500/15 text-red-300' : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {call.error ? 'Failed' : 'OK'}
                        </span>
                      </summary>
                      <div className="mt-3 space-y-3">
                        <LlmText label="System prompt" text={call.system} />
                        <LlmText label="Prompt" text={call.prompt} />
                        {call.error ? (
                          <LlmText label="Error" text={call.error} />
                        ) : (
                          <LlmText label="Reply" text={call.reply ?? ''} />
                        )}
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
              {totalPages > 1 && (
                <div className="mt-4 flex items-center justify-between text-sm">
                  <span className="text-white/60">
                    Page {currentPage} of {totalPages}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="ghost"
                      className="border border-white/10 px-3 py-1 text-xs"
                      onClick={() => setPage(Math.max(1, currentPage - 1))}
                      disabled={currentPage <= 1 || activity.isFetching}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="ghost"
                      className="border border-white/10 px-3 py-1 text-xs"
                      onClick={() => setPage(Math.min(totalPages, currentPage + 1))}
                      disabled={currentPage >= totalPages || activity.isFetching}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}

function LlmText({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = () => {
    void copyToClipboard(text).then((ok) => {
      if (ok) {
        setCopied(true)
        setTimeout(() => setCopied(false), 2000)
      }
    })
  }

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <p className="text-xs font-medium uppercase tracking-wide text-white/45">{label}</p>
        <Button
          variant="ghost"
          className="border border-white/10 px-2 py-0.5 text-xs"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={handleCopy}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-black/30 p-3 font-mono text-xs text-white/80">
        {text}
      </pre>
    </div>
  )
}
