import type { components, Me, ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { api, copyToClipboard, errorMessage } from '../api'
import { Link } from '../nav'
import { usePlatform } from '../platform'
import { useServer } from '../server'
import { tw } from '../tw'
import { Button, Checkbox, Dialog, ErrorText, Field, Icon, T, Tap } from '../ui'
import { OnBadge, ToggleSwitch, mono } from './SettingsLayout'

type BuiltInProvider = 'ollama' | 'gemini' | 'openai' | 'claude'
type Provider = string
type ToggleablePurpose = NonNullable<ServerSettings['llm']['disabled_purposes']>[number]
type PurposeModelMap = NonNullable<ServerSettings['llm']['purpose_models']>
type OpenAiEndpoint = NonNullable<ServerSettings['llm']['openai_endpoints']>[number]
type FeatureWeight = 'Light' | 'Medium' | 'Heavy'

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

function tierBadgeStyles(tier: FeatureWeight) {
  return {
    bg:
      tier === 'Light'
        ? tw`bg-emerald-500/15`
        : tier === 'Medium'
          ? tw`bg-amber-500/15`
          : tw`bg-violet-500/15`,
    text:
      tier === 'Light'
        ? tw`text-emerald-300`
        : tier === 'Medium'
          ? tw`text-amber-300`
          : tw`text-violet-300`,
  }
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
  if (p === 'on_device') return 'On-device AI'
  if (isOpenAiProvider(p)) {
    return endpointOf(llm, p)?.name ?? PROVIDER_LABELS.openai
  }
  return PROVIDER_LABELS[p as BuiltInProvider] ?? p
}

function shortProviderLabel(llm: ServerSettings['llm'], p: Provider): string {
  if (p === 'on_device') return 'On-device'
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
      <View style={tw`gap-6`}>
        <AutoAnalyzeSection me={me} settings={settings} />
        <AiFeaturesSection me={me} settings={settings} />
      </View>
    )
  }
  return (
    <View style={tw`gap-6`}>
      <OnDeviceAiCard settings={settings} />
      <LlmSection me={me} settings={settings} />
    </View>
  )
}

function OnDeviceAiCard({ settings }: { settings: ServerSettings }) {
  const server = useServer()
  const queryClient = useQueryClient()
  const isEnabled = settings.llm.order.includes('on_device')
  const showCard = server.isLocal || isEnabled

  const statusQuery = useQuery({
    queryKey: ['llm', 'on-device', 'status'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/settings/llm/on-device/status')
      if (error) throw new Error(errorMessage(error))
      return data
    },
    enabled: showCard,
  })

  const enableMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.PUT('/api/v1/settings/llm', {
        body: { provider: 'on_device', set_as_default: true },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      queryClient.invalidateQueries({ queryKey: ['persona'] })
    },
  })

  const disableMutation = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.DELETE('/api/v1/settings/llm/{provider}', {
        params: { path: { provider: 'on_device' } },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      queryClient.invalidateQueries({ queryKey: ['persona'] })
    },
  })

  if (!showCard) return null
  const status = statusQuery.data

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-3`}>
        <View style={tw`flex-1`}>
          <T accessibilityRole="header" style={tw`font-semibold text-white`}>
            On-device AI (Gemini Nano / Apple Intelligence)
          </T>
          <T style={tw`mt-1 text-sm text-white/60`}>
            Run film notes and taste analysis privately on your phone with zero cloud API calls when your device
            supports native on-device AI.
          </T>
        </View>
        {isEnabled && <OnBadge on>On</OnBadge>}
      </View>

      {statusQuery.isPending ? (
        <T style={tw`mt-3 text-xs text-white/45`}>Checking on-device AI runtime…</T>
      ) : status?.available ? (
        <View style={tw`mt-4 gap-3`}>
          <T style={tw`text-sm text-emerald-300`}>
            Ready: {status.engine}
            {status.model ? ` (${status.model})` : ''}
          </T>
          <View style={tw`flex-row gap-2`}>
            {isEnabled ? (
              <Button
                variant="ghost"
                style={tw`border border-white/10`}
                disabled={disableMutation.isPending}
                onPress={() => disableMutation.mutate()}
              >
                {disableMutation.isPending ? 'Turning off…' : 'Turn off on-device AI'}
              </Button>
            ) : (
              <Button disabled={enableMutation.isPending} onPress={() => enableMutation.mutate()}>
                {enableMutation.isPending ? 'Testing & enabling…' : 'Enable on-device AI'}
              </Button>
            )}
          </View>
        </View>
      ) : (
        <View style={tw`mt-3 gap-1.5 rounded-lg border border-white/10 bg-white/3 p-3`}>
          <T style={tw`text-xs font-medium text-white/80`}>Not detected on this device</T>
          <T style={tw`text-xs text-white/55`}>
            {status?.reason ||
              'Native on-device AI requires Android AICore (Gemini Nano) or iOS Apple Intelligence on a supported device.'}
          </T>
          <T style={tw`text-xs text-white/45`}>
            Tip: You can also run a local phone LLM app (like PocketPal or Termux Ollama) and connect it below via
            OpenAI-compatible or Ollama at <T style={[tw`text-xs text-white/70`, mono]}>http://127.0.0.1:11434</T>.
          </T>
        </View>
      )}

      {enableMutation.error && <ErrorText style={tw`mt-3`}>{enableMutation.error.message}</ErrorText>}
      {disableMutation.error && <ErrorText style={tw`mt-3`}>{disableMutation.error.message}</ErrorText>}
    </View>
  )
}

function LlmSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const { openUrl } = usePlatform()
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
      const isOllama = provider === 'ollama'
      const effectiveModel = trimmedModel || (savedModels.length > 0 ? modelOf(activeProviderId) : '')
      const { data, error } = await api.PUT('/api/v1/settings/llm', {
        body: {
          provider: activeProviderId,
          model: effectiveModel || null,
          set_as_default: !isAddingNewModel,
          ollama_url: isOllama ? ollamaUrl : null,
          ollama_web_search_api_key: isOllama ? ollamaSearchKey || null : null,
          clear_ollama_web_search_api_key: isOllama ? clearOllamaSearchKey : false,
          ollama_searxng_url: isOllama ? ollamaSearxngUrl : null,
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
      setTierFilter('All')
    },
  })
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

  // What the web form's `required` fields block.
  const missingRequired =
    provider === 'ollama'
      ? !ollamaUrl.trim() || (savedModels.length === 0 && !model.trim())
      : provider === 'gemini'
        ? !llm.gemini_configured && !geminiKey
        : provider === 'openai'
          ? !openaiKeySavedForUrl && !openaiKey
          : !llm.claude_configured && !claudeKey
  const submit = () => {
    if (!save.isPending && !missingRequired) save.mutate()
  }

  const smallButton = tw`rounded px-2 py-0.5`

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          AI models
        </T>
        <OnBadge on={llm.order.length > 0}>
          {llm.order.length === 0 ? 'Off' : llm.order.map((p) => shortProviderLabel(llm, p)).join(' → ')}
        </OnBadge>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Optional. An LLM sums up each user’s taste on their My Profile page, reviews the top of each feed with what they
        liked or disliked about films, suggests a few films of its own, picks mood tags, and answers “Why this?”.
        Recommendations work without it.
      </T>
      {me.is_admin ? (
        <>
          {llm.order.length > 0 && (
            <View style={tw`mt-4`}>
              <T style={tw`text-sm font-medium text-white/80`}>Order</T>
              <View style={tw`mt-2 gap-2`}>
                {llm.order.map((p, n) => (
                  <View key={p} style={tw`flex-row items-center gap-3 rounded-lg border border-white/10 px-3 py-2`}>
                    <T style={tw`w-8 text-xs text-white/45`}>{ordinal(n)}</T>
                    <View style={tw`flex-1 flex-row flex-wrap items-center`}>
                      <T style={tw`text-sm text-white`}>
                        {providerLabel(llm, p)} <T style={tw`text-sm text-white/45`}>· {modelOf(p) || defaultModelOf(p)}</T>
                      </T>
                      {modelsOfProvider(llm, p).length > 1 && (
                        <View style={tw`ml-2 rounded bg-white/10 px-1.5 py-0.5`}>
                          <T style={tw`text-xs text-white/65`}>+{modelsOfProvider(llm, p).length - 1} more</T>
                        </View>
                      )}
                      {p === 'ollama' && (llm.ollama_searxng_url || llm.ollama_web_search_configured) && (
                        <View style={tw`ml-2 rounded bg-emerald-500/15 px-1.5 py-0.5`}>
                          <T style={tw`text-xs text-emerald-300`}>web search</T>
                        </View>
                      )}
                    </View>
                    {llm.order.length > 1 && n > 0 && (
                      <Tap
                        accessibilityLabel={`Move ${providerLabel(llm, p)} up`}
                        disabled={change.isPending}
                        onPress={() => {
                          const next = [...llm.order]
                          ;[next[n - 1], next[n]] = [next[n], next[n - 1]]
                          change.mutate({ order: next })
                        }}
                        style={smallButton}
                        activeStyle={tw`bg-white/10`}
                      >
                        <T style={tw`text-sm text-white/60`}>↑</T>
                      </Tap>
                    )}
                    {llm.order.length > 1 && n < llm.order.length - 1 && (
                      <Tap
                        accessibilityLabel={`Move ${providerLabel(llm, p)} down`}
                        disabled={change.isPending}
                        onPress={() => {
                          const next = [...llm.order]
                          ;[next[n], next[n + 1]] = [next[n + 1], next[n]]
                          change.mutate({ order: next })
                        }}
                        style={smallButton}
                        activeStyle={tw`bg-white/10`}
                      >
                        <T style={tw`text-sm text-white/60`}>↓</T>
                      </Tap>
                    )}
                    <Tap disabled={change.isPending} onPress={() => change.mutate({ remove: p })} style={smallButton} activeStyle={tw`bg-white/10`}>
                      <T style={tw`text-xs text-white/60`}>Turn off</T>
                    </Tap>
                  </View>
                ))}
              </View>
              <T style={tw`mt-2 text-xs text-white/45`}>
                {llm.order.length > 1
                  ? 'The first is always asked first. If it fails, for example at Gemini’s free daily limit or with Ollama switched off, the second answers.'
                  : 'Set up the other provider too and it answers whenever this one fails.'}
              </T>
              {change.error && <ErrorText>{change.error.message}</ErrorText>}
            </View>
          )}
          <View style={tw`mt-5 gap-4`}>
            <T style={tw`text-sm font-medium text-white/80`}>Set up a provider</T>
            <View accessibilityRole="radiogroup" accessibilityLabel="LLM provider" style={tw`flex-row flex-wrap gap-2`}>
              {(['ollama', 'gemini', 'openai', 'claude'] as const).map((p) => {
                const selected = provider === p
                return (
                  <Tap
                    key={p}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => choose(p)}
                    style={[tw`flex-row items-center rounded-full border px-3 py-1`, selected ? tw`border-accent bg-accent/15` : tw`border-white/10`]}
                    activeStyle={!selected && tw`border-white/25`}
                  >
                    <T style={[tw`text-sm`, selected ? tw`text-accent-strong` : tw`text-white/65`]}>
                      {PROVIDER_LABELS[p]}
                      {(p === 'openai' ? llm.order.some(isOpenAiProvider) : llm.order.includes(p)) && (
                        <T style={[tw`text-xs opacity-60`, selected ? tw`text-accent-strong` : tw`text-white/65`]}>
                          {'  '}
                          {p === 'openai' && llm.order.filter(isOpenAiProvider).length > 1
                            ? `${llm.order.filter(isOpenAiProvider).length} in use`
                            : 'in use'}
                        </T>
                      )}
                    </T>
                  </Tap>
                )
              })}
            </View>
            {provider === 'ollama' && (
              <>
                <T style={tw`text-sm text-white/55`}>
                  Runs on your own hardware; nothing leaves your network. Install{' '}
                  <T accessibilityRole="link" style={tw`text-sm text-accent`} onPress={() => void openUrl('https://ollama.com')}>
                    Ollama
                  </T>{' '}
                  and pull a model first, for example <T style={[tw`text-sm text-white/80`, mono]}>ollama pull llama3.2:3b</T> or{' '}
                  <T style={[tw`text-sm text-white/80`, mono]}>ollama pull gemma4</T>.
                </T>
                <Field label="Ollama URL" placeholder="http://192.168.1.10:11434" keyboardType="url" value={ollamaUrl} onChangeText={setOllamaUrl} />
                <Field
                  label={savedModels.length > 0 ? 'Add model' : 'Model'}
                  placeholder="gemma4"
                  hint={
                    savedModels.length > 0
                      ? 'Enter another pulled Ollama model to add it, or leave blank to update connection settings.'
                      : undefined
                  }
                  value={model}
                  onChangeText={setModel}
                />
                <Field
                  label="SearXNG URL (optional web search)"
                  placeholder="http://192.168.1.10:8080"
                  keyboardType="url"
                  hint="Self-hosted SearXNG instance with JSON format enabled. Used first when a tool-calling model (such as gemma4) searches the web."
                  value={ollamaSearxngUrl}
                  onChangeText={setOllamaSearxngUrl}
                />
                <Field
                  label="Ollama Web Search API key (optional)"
                  secureTextEntry
                  autoComplete="off"
                  placeholder={llm.ollama_web_search_configured ? 'Saved; leave blank to keep it' : ''}
                  hint="Free API key from ollama.com/settings/keys for https://ollama.com/api/web_search. Used when SearXNG is not set or unreachable."
                  value={ollamaSearchKey}
                  onChangeText={(v) => {
                    setOllamaSearchKey(v)
                    if (v) setClearOllamaSearchKey(false)
                  }}
                />
                {llm.ollama_web_search_configured && !ollamaSearchKey && (
                  <Checkbox
                    checked={clearOllamaSearchKey}
                    onChange={setClearOllamaSearchKey}
                    label="Remove saved Ollama Web Search API key on save"
                    labelStyle={tw`text-xs text-white/65`}
                  />
                )}
              </>
            )}
            {provider === 'gemini' && (
              <>
                <View style={tw`rounded-lg bg-amber-500/10 px-3 py-2`}>
                  <T style={tw`text-sm text-amber-200`}>
                    Gemini sends a summary of each user’s ratings (film titles, genres, languages, and favourite filmmakers) to
                    Google. On Google’s free tier, Google may use this data to improve its products.
                  </T>
                </View>
                <Field
                  label="Gemini API key"
                  secureTextEntry
                  autoComplete="off"
                  placeholder={llm.gemini_configured ? 'Saved; leave blank to keep it' : ''}
                  hint="Create one at aistudio.google.com/apikey."
                  value={geminiKey}
                  onChangeText={setGeminiKey}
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
                  onChangeText={setModel}
                />
              </>
            )}
            {provider === 'openai' && (
              <>
                <T style={tw`text-sm text-white/55`}>
                  Works with OpenAI, Groq (free tier), OpenRouter (free models), Mistral, or a local LM Studio server.
                  You can save multiple endpoints with different URLs and API keys.
                </T>
                {openAiEndpoints.length > 0 && (
                  <View style={tw`gap-1.5`}>
                    <T style={tw`text-xs font-medium text-white/65`}>Saved endpoints</T>
                    <View style={tw`flex-row flex-wrap gap-2`}>
                      {openAiEndpoints.map((ep) => {
                        const selected = !isCreatingNewOpenAi && activeOpenAi?.id === ep.id
                        return (
                          <Tap
                            key={ep.id}
                            onPress={() => selectOpenAiEndpoint(ep.id)}
                            style={[
                              tw`flex-row items-center rounded-lg border px-2.5 py-1`,
                              selected ? tw`border-accent bg-accent/15` : tw`border-white/10`,
                            ]}
                            activeStyle={!selected && tw`border-white/25`}
                          >
                            <T style={[tw`text-xs`, selected ? tw`text-accent-strong` : tw`text-white/70`]}>
                              {ep.name}
                              {llm.order.includes(ep.id) && (
                                <T style={[tw`text-xs opacity-60`, selected ? tw`text-accent-strong` : tw`text-white/70`]}>
                                  {'  '}in use
                                </T>
                              )}
                            </T>
                          </Tap>
                        )
                      })}
                      <Tap
                        onPress={() => selectOpenAiEndpoint('__new__')}
                        style={[
                          tw`rounded-lg border px-2.5 py-1`,
                          isCreatingNewOpenAi ? tw`border-accent bg-accent/15` : tw`border-white/20`,
                        ]}
                        activeStyle={!isCreatingNewOpenAi && tw`border-white/35`}
                      >
                        <T style={[tw`text-xs`, isCreatingNewOpenAi ? tw`text-accent-strong` : tw`text-white/65`]}>
                          + Add endpoint
                        </T>
                      </Tap>
                    </View>
                  </View>
                )}
                <Field
                  label="Name (optional)"
                  placeholder={isOpenRouter ? 'OpenRouter' : 'Groq, OpenAI, LM Studio…'}
                  hint="Friendly label shown in the order list and AI features. Leave blank to derive from the URL."
                  value={openaiName}
                  onChangeText={setOpenaiName}
                />
                <Field
                  label="Base URL"
                  placeholder={llm.default_openai_url}
                  keyboardType="url"
                  hint={`Default: ${llm.default_openai_url}. For Groq use https://api.groq.com/openai/v1; for OpenRouter use https://openrouter.ai/api/v1.`}
                  value={openaiUrl}
                  onChangeText={setOpenaiUrl}
                />
                <Field
                  label="API key"
                  secureTextEntry
                  autoComplete="off"
                  placeholder={openaiKeySavedForUrl ? 'Saved; leave blank to keep it' : isOpenRouter ? 'sk-or-v1-…' : ''}
                  hint={isOpenRouter ? 'Create a key (starts with sk-or-) at openrouter.ai/settings/keys.' : undefined}
                  value={openaiKey}
                  onChangeText={setOpenaiKey}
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
                  onChangeText={setModel}
                />
              </>
            )}
            {provider === 'claude' && (
              <>
                <T style={tw`text-sm text-white/55`}>Uses Anthropic’s Claude Messages API.</T>
                <Field
                  label="Anthropic API key"
                  secureTextEntry
                  autoComplete="off"
                  placeholder={llm.claude_configured ? 'Saved; leave blank to keep it' : ''}
                  hint="Create one at console.anthropic.com."
                  value={claudeKey}
                  onChangeText={setClaudeKey}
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
                  onChangeText={setModel}
                />
              </>
            )}
            <View style={tw`gap-2`}>
              <View style={tw`flex-row flex-wrap items-center gap-2`}>
                <Button
                  variant="ghost"
                  style={tw`border border-white/15 bg-white/5 px-3 py-1.5`}
                  textStyle={tw`text-xs text-white/80`}
                  disabled={fetchModels.isPending}
                  onPress={() => fetchModels.mutate()}
                >
                  {fetchModels.isPending
                    ? 'Fetching models…'
                    : fetchedModels
                      ? 'Refresh models'
                      : 'Fetch available models'}
                </Button>
                {fetchedModels && (
                  <T style={tw`text-xs text-white/50`}>
                    {fetchedModels.length === 0
                      ? 'No chat models returned.'
                      : `${fetchedModels.length} available`}
                  </T>
                )}
              </View>
              {fetchModels.error && <ErrorText>{fetchModels.error.message}</ErrorText>}
              {fetchedModels && fetchedModels.length > 0 && (() => {
                const visible =
                  tierFilter === 'All'
                    ? fetchedModels
                    : fetchedModels.filter((item) => item.tier === tierFilter)
                const tierBg = (t: FeatureWeight) =>
                  t === 'Light'
                    ? tw`bg-emerald-500/15`
                    : t === 'Medium'
                      ? tw`bg-amber-500/15`
                      : tw`bg-violet-500/15`
                const tierText = (t: FeatureWeight) =>
                  t === 'Light'
                    ? tw`text-emerald-300`
                    : t === 'Medium'
                      ? tw`text-amber-300`
                      : tw`text-violet-300`
                return (
                  <View style={tw`gap-2`}>
                    <View style={tw`flex-row flex-wrap gap-1.5`}>
                      {(['All', 'Light', 'Medium', 'Heavy'] as const).map((tier) => {
                        const active = tierFilter === tier
                        return (
                          <Tap
                            key={tier}
                            onPress={() => setTierFilter(tier)}
                            style={[
                              tw`rounded-full border px-2 py-0.5`,
                              tier === 'All'
                                ? active
                                  ? tw`border-accent bg-accent/15`
                                  : tw`border-white/10`
                                : [
                                    tierBg(tier),
                                    active ? tw`border-white/40` : tw`border-transparent opacity-65`,
                                  ],
                            ]}
                          >
                            <T
                              style={[
                                tw`text-xs font-medium`,
                                tier === 'All'
                                  ? active
                                    ? tw`text-accent-strong`
                                    : tw`text-white/60`
                                  : tierText(tier),
                              ]}
                            >
                              {tier}
                            </T>
                          </Tap>
                        )
                      })}
                    </View>
                    <ScrollView
                      style={tw`max-h-56 rounded-lg border border-white/10 bg-black/30`}
                      nestedScrollEnabled
                    >
                      {visible.length === 0 ? (
                        <T style={tw`px-3 py-2 text-xs text-white/45`}>No matching models.</T>
                      ) : (
                        visible.map((item, idx) => {
                          const isSelected = model === item.id
                          const isSaved = savedModels.includes(item.id)
                          return (
                            <Tap
                              key={item.id}
                              onPress={() => setModel(item.id)}
                              style={[
                                tw`flex-row items-center justify-between gap-2 px-3 py-2`,
                                idx > 0 && tw`border-t border-white/5`,
                                isSelected && tw`bg-accent/15`,
                              ]}
                              activeStyle={tw`bg-white/10`}
                            >
                              <T numberOfLines={1} style={[tw`shrink text-xs text-white/85`, mono]}>
                                {item.id}
                              </T>
                              <View style={tw`shrink-0 flex-row items-center gap-1.5`}>
                                {isSaved && (
                                  <View style={tw`rounded bg-white/10 px-1.5 py-0.5`}>
                                    <T style={tw`text-xs text-white/60`}>saved</T>
                                  </View>
                                )}
                                <View style={[tw`rounded-full px-2 py-0.5`, tierBg(item.tier)]}>
                                  <T style={[tw`text-xs font-medium`, tierText(item.tier)]}>
                                    {item.tier}
                                  </T>
                                </View>
                              </View>
                            </Tap>
                          )
                        })
                      )}
                    </ScrollView>
                  </View>
                )
              })()}
            </View>
            {savedModels.length > 0 && (
              <View style={tw`gap-2`}>
                <T style={tw`text-xs font-medium text-white/65`}>Saved models</T>
                <View style={tw`flex-row flex-wrap gap-2`}>
                  {savedModels.map((m) => {
                    const isDefault = m === (modelOf(activeProviderId) || defaultModelOf(activeProviderId))
                    const canRemove = savedModels.length > 1 || !inUse
                    return (
                      <View
                        key={m}
                        style={[
                          tw`flex-row items-center gap-1.5 rounded-lg border px-2.5 py-1`,
                          isDefault ? tw`border-accent/40 bg-accent/10` : tw`border-white/10 bg-white/5`,
                        ]}
                      >
                        <T style={[tw`text-xs text-white/85`, mono]}>{m}</T>
                        {isDefault ? (
                          <View style={tw`rounded bg-accent/20 px-1.5 py-0.5`}>
                            <T style={tw`text-[10px] font-medium text-accent-strong`}>default</T>
                          </View>
                        ) : (
                          <Tap
                            disabled={manageModel.isPending}
                            onPress={() => manageModel.mutate({ setDefault: m })}
                            style={tw`rounded px-1.5 py-0.5`}
                            activeStyle={tw`bg-white/10`}
                          >
                            <T style={tw`text-xs text-white/60`}>Set default</T>
                          </Tap>
                        )}
                        {canRemove && (
                          <Tap
                            accessibilityLabel={`Remove ${m}`}
                            disabled={manageModel.isPending}
                            onPress={() => manageModel.mutate({ remove: m })}
                            style={tw`rounded px-1`}
                            activeStyle={tw`bg-white/10`}
                          >
                            <T style={tw`text-xs text-white/55`}>×</T>
                          </Tap>
                        )}
                      </View>
                    )
                  })}
                </View>
                {manageModel.error && <ErrorText>{manageModel.error.message}</ErrorText>}
              </View>
            )}
            {save.error && <ErrorText>{save.error.message}</ErrorText>}
            {save.isSuccess && <T style={tw`text-sm text-emerald-300`}>Test prompt answered; settings saved.</T>}
            <View style={tw`flex-row flex-wrap items-center gap-3`}>
              <Button style={tw`self-start`} onPress={submit} disabled={save.isPending || missingRequired}>
                {save.isPending
                  ? 'Testing…'
                  : isAddingNewModel
                    ? 'Test and add model'
                    : inUse
                      ? 'Test and save'
                      : 'Test and add'}
              </Button>
              {activeOpenAi && (
                <Button
                  variant="ghost"
                  style={tw`border border-white/10 px-3 py-2`}
                  textStyle={tw`text-xs text-white/60`}
                  disabled={manageModel.isPending}
                  onPress={() => manageModel.mutate({ deleteEndpoint: activeOpenAi.id })}
                >
                  Delete endpoint
                </Button>
              )}
            </View>
          </View>
        </>
      ) : (
        <T style={tw`mt-4 text-sm text-white/50`}>Only an admin can change this.</T>
      )}
    </View>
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
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-4`}>
        <View style={tw`shrink`}>
          <T accessibilityRole="header" style={tw`font-semibold text-white`}>
            Auto-analyze movies on open
          </T>
          <T style={tw`mt-1 text-sm text-white/60`}>
            Automatically run AI analysis when clicking a movie poster if that film has not been analyzed yet, populating both
            its details fit note and Family Watchability scores.
          </T>
        </View>
        {me.is_admin ? (
          <ToggleSwitch label="Auto-analyze movies on open" checked={enabled} onChange={(v) => save.mutate(v)} disabled={save.isPending} />
        ) : (
          <View style={tw`shrink-0`}>
            <OnBadge on={enabled}>{enabled ? 'On' : 'Off'}</OnBadge>
          </View>
        )}
      </View>
      {settings.llm.order.length === 0 && (
        <T style={tw`mt-3 text-xs text-amber-300/80`}>
          Configure an AI provider in{' '}
          <Link to="/settings/ai/models" style={tw`text-xs text-amber-200 underline`}>
            AI Models
          </Link>{' '}
          before automatic analysis can run.
        </T>
      )}
      {!me.is_admin && <T style={tw`mt-3 text-sm text-white/50`}>Only an admin can change this.</T>}
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
    </View>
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
      value: `${p}::${m}`,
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
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        AI features
      </T>
      <T style={tw`mt-1 text-sm text-white/60`}>
        Turn individual AI calls on or off and optionally pick a specific configured model for each feature. Disabling
        slow or failing features prevents them from running automatically or blocking movie popups.
      </T>
      <View style={tw`mt-4`}>
        {AI_FEATURES.map((feature, index) => {
          const enabled = !disabledSet.has(feature.id)
          const override = purposeModels[feature.id]
          const overrideKey = override ? `${override.provider}::${override.model}` : ''
          const overrideMissing =
            override !== undefined && !modelOptions.some((option) => option.value === overrideKey)
          const selectOptions: { value: string; label: string; tier?: FeatureWeight }[] = [
            { value: '', label: 'Default (follow order)' },
            ...(overrideMissing && override
              ? [
                  {
                    value: overrideKey,
                    label: `${shortProviderLabel(llm, override.provider)} · ${override.model} (inactive)`,
                    tier: classifyModelTier(override.model),
                  },
                ]
              : []),
            ...modelOptions,
          ]
          const weightBg =
            feature.weight === 'Light'
              ? tw`bg-emerald-500/15`
              : feature.weight === 'Medium'
                ? tw`bg-amber-500/15`
                : tw`bg-violet-500/15`
          const weightText =
            feature.weight === 'Light'
              ? tw`text-emerald-300`
              : feature.weight === 'Medium'
                ? tw`text-amber-300`
                : tw`text-violet-300`
          return (
            <View
              key={feature.id}
              style={[
                tw`gap-2.5 py-3`,
                index > 0 && tw`border-t border-white/10`,
                index === 0 && tw`pt-0`,
                index === AI_FEATURES.length - 1 && tw`pb-0`,
              ]}
            >
              <View style={tw`flex-row items-center justify-between gap-4`}>
                <View style={tw`min-w-0 shrink`}>
                  <View style={tw`flex-row flex-wrap items-center gap-2`}>
                    <T style={tw`text-sm font-medium text-white`}>{feature.label}</T>
                    <View style={[tw`rounded-full px-2 py-0.5`, weightBg]}>
                      <T style={[tw`text-xs font-medium`, weightText]}>{feature.weight}</T>
                    </View>
                  </View>
                  <T style={tw`mt-0.5 text-xs text-white/55`}>{feature.description}</T>
                  <T style={tw`mt-1 text-xs text-white/40`}>
                    <T style={tw`text-xs text-white/55`}>Suggested model: </T>
                    {feature.modelTip}
                  </T>
                </View>
                {me.is_admin ? (
                  <ToggleSwitch
                    label={feature.label}
                    checked={enabled}
                    onChange={(v) => toggle(feature.id, v)}
                    disabled={save.isPending}
                  />
                ) : (
                  <View style={tw`shrink-0 flex-row items-center gap-2`}>
                    {enabled && override && (
                      <View style={tw`rounded-full bg-white/10 px-2.5 py-0.5`}>
                        <T style={tw`text-xs text-white/70`}>
                          {shortProviderLabel(llm, override.provider)} · {override.model}
                        </T>
                      </View>
                    )}
                    <OnBadge on={enabled}>{enabled ? 'On' : 'Off'}</OnBadge>
                  </View>
                )}
              </View>
              {me.is_admin && (modelOptions.length > 0 || override) && (
                <ModelPickerModal
                  label={`Model for ${feature.label}`}
                  value={overrideKey}
                  options={selectOptions}
                  onChange={(v) => selectModel(feature.id, v)}
                  disabled={!enabled || save.isPending}
                />
              )}
            </View>
          )
        })}
      </View>
      {!me.is_admin && <T style={tw`mt-3 text-sm text-white/50`}>Only an admin can change this.</T>}
      {save.error && <ErrorText style={tw`mt-3`}>{save.error.message}</ErrorText>}
    </View>
  )
}

function ModelPickerModal({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: string
  options: { value: string; label: string; tier?: FeatureWeight }[]
  onChange: (value: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.value === value)
  const currentBadge = current?.tier ? tierBadgeStyles(current.tier) : null
  return (
    <>
      <Tap
        accessibilityLabel={label}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={tw`flex-row items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 px-3 py-1.5`}
      >
        <View style={tw`min-w-0 shrink flex-row items-center gap-2`}>
          <T numberOfLines={1} style={tw`shrink text-xs text-white/85`}>
            {current?.label ?? 'Default (follow order)'}
          </T>
          {current?.tier && currentBadge && (
            <View style={[tw`shrink-0 rounded-full px-1.5 py-0.5`, currentBadge.bg]}>
              <T style={[tw`text-xs font-medium`, currentBadge.text]}>{current.tier}</T>
            </View>
          )}
        </View>
        <Icon d="M6 9l6 6 6-6" size={14} color="rgba(255,255,255,0.5)" />
      </Tap>
      <Dialog visible={open} onClose={() => setOpen(false)} maxWidth={440} label={label}>
        <T style={tw`px-5 pt-5 pb-2 text-xs font-medium tracking-wide text-white/40 uppercase`}>{label}</T>
        <ScrollView style={tw`max-h-96 px-2 pb-3`}>
          {options.map((option) => {
            const selected = option.value === value
            const badge = option.tier ? tierBadgeStyles(option.tier) : null
            return (
              <Tap
                key={option.value}
                hasTVPreferredFocus={selected}
                accessibilityState={{ selected }}
                onPress={() => {
                  setOpen(false)
                  onChange(option.value)
                }}
                style={[
                  tw`flex-row items-center justify-between gap-2 rounded-lg px-3 py-2.5`,
                  selected && tw`bg-accent/15`,
                ]}
                activeStyle={tw`bg-white/10`}
              >
                <T numberOfLines={1} style={[tw`shrink text-sm`, selected ? tw`font-medium text-accent-strong` : tw`text-white/80`]}>
                  {option.label}
                </T>
                {option.tier && badge && (
                  <View style={[tw`shrink-0 rounded-full px-2 py-0.5`, badge.bg]}>
                    <T style={[tw`text-xs font-medium`, badge.text]}>{option.tier}</T>
                  </View>
                )}
              </Tap>
            )
          })}
        </ScrollView>
      </Dialog>
    </>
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
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <View style={tw`flex-row items-center justify-between gap-3`}>
        <T accessibilityRole="header" style={tw`font-semibold text-white`}>
          AI activity
        </T>
        <Button
          variant="ghost"
          style={tw`border border-white/10 px-2.5 py-1`}
          textStyle={tw`text-xs`}
          onPress={() => void activity.refetch()}
          disabled={activity.isFetching}
        >
          Refresh
        </Button>
      </View>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Every request iWantToWatch sent to the AI in the last 24 hours, with the exact prompt and reply.
      </T>
      {activity.error && <ErrorText style={tw`mt-3`}>{activity.error.message}</ErrorText>}
      {data && (
        <>
          <T accessibilityLabel="AI call counts" style={tw`mt-4 text-sm`}>
            <T style={tw`text-sm font-medium text-white`}>{data.last_hour}</T>
            <T style={tw`text-sm text-white/60`}> in the last hour · </T>
            <T style={tw`text-sm font-medium text-white`}>{data.last_day}</T>
            <T style={tw`text-sm text-white/60`}> in the last day</T>
            {data.failed_last_day > 0 && <T style={tw`text-sm text-red-300`}> · {data.failed_last_day} failed</T>}
          </T>
          {data.calls.length === 0 ? (
            <T style={tw`mt-3 text-sm text-white/50`}>No AI calls in the last 24 hours.</T>
          ) : (
            <>
              <View style={tw`mt-3 border-t border-b border-white/10`}>
                {data.calls.map((call, i) => (
                  <CallRow key={call.id} call={call} first={i === 0} />
                ))}
              </View>
              {totalPages > 1 && (
                <View style={tw`mt-4 flex-row items-center justify-between`}>
                  <T style={tw`text-sm text-white/60`}>
                    Page {currentPage} of {totalPages}
                  </T>
                  <View style={tw`flex-row gap-2`}>
                    <Button
                      variant="ghost"
                      style={tw`border border-white/10 px-3 py-1`}
                      textStyle={tw`text-xs`}
                      onPress={() => setPage(Math.max(1, currentPage - 1))}
                      disabled={currentPage <= 1 || activity.isFetching}
                    >
                      Previous
                    </Button>
                    <Button
                      variant="ghost"
                      style={tw`border border-white/10 px-3 py-1`}
                      textStyle={tw`text-xs`}
                      onPress={() => setPage(Math.min(totalPages, currentPage + 1))}
                      disabled={currentPage >= totalPages || activity.isFetching}
                    >
                      Next
                    </Button>
                  </View>
                </View>
              )}
            </>
          )}
        </>
      )}
    </View>
  )
}

type LlmCall = components['schemas']['LlmCallOut']

function CallRow({ call, first }: { call: LlmCall; first: boolean }) {
  const [open, setOpen] = useState(false)
  const tabular = { fontVariant: ['tabular-nums' as const] }
  return (
    <View style={[tw`py-2.5`, !first && tw`border-t border-white/10`]}>
      <Tap
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={tw`flex-row flex-wrap items-center gap-x-3 gap-y-1 rounded`}
      >
        <T style={[tw`text-sm text-white/45`, tabular]}>
          {new Date(call.created_at).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </T>
        <T style={tw`text-sm font-medium text-white`}>{PURPOSES[call.purpose] ?? call.purpose}</T>
        {call.user && <T style={tw`text-sm text-white/60`}>for {call.user}</T>}
        <T style={tw`text-sm text-white/45`}>{call.model}</T>
        <T style={[tw`text-sm text-white/45`, tabular]}>{(call.duration_ms / 1000).toFixed(1)} s</T>
        <View style={[tw`ml-auto rounded px-1.5 py-0.5`, call.error ? tw`bg-red-500/15` : tw`bg-emerald-500/15`]}>
          <T style={[tw`text-xs`, call.error ? tw`text-red-300` : tw`text-emerald-300`]}>{call.error ? 'Failed' : 'OK'}</T>
        </View>
      </Tap>
      {open && (
        <View style={tw`mt-3 gap-3`}>
          <LlmText label="System prompt" text={call.system} />
          <LlmText label="Prompt" text={call.prompt} />
          {call.error ? <LlmText label="Error" text={call.error} /> : <LlmText label="Reply" text={call.reply ?? ''} />}
        </View>
      )}
    </View>
  )
}

function LlmText({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  const handleCopy = () => {
    void copyToClipboard(text).then((ok) => {
      if (ok) setCopied(true)
    })
  }

  return (
    <View>
      <View style={tw`mb-1 flex-row items-center justify-between gap-2`}>
        <T style={tw`text-xs font-medium tracking-wide text-white/45 uppercase`}>{label}</T>
        <Button
          variant="ghost"
          style={tw`border border-white/10 px-2 py-0.5`}
          textStyle={tw`text-xs`}
          accessibilityLabel={`Copy ${label.toLowerCase()}`}
          onPress={handleCopy}
        >
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </View>
      <ScrollView style={tw`max-h-64 rounded-lg bg-black/30`} contentContainerStyle={tw`p-3`} nestedScrollEnabled>
        <T selectable style={[tw`text-xs text-white/80`, mono]}>
          {text}
        </T>
      </ScrollView>
    </View>
  )
}
