import type { components, Me, ServerSettings } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ScrollView, View } from 'react-native'
import { api, copyToClipboard, errorMessage } from '../api'
import { usePlatform } from '../platform'
import { tw } from '../tw'
import { Button, Checkbox, ErrorText, Field, Select, T, Tap } from '../ui'
import { OnBadge, ToggleSwitch, mono } from './SettingsLayout'

type Provider = ServerSettings['llm']['order'][number]
type ToggleablePurpose = NonNullable<ServerSettings['llm']['disabled_purposes']>[number]
type PurposeModelMap = NonNullable<ServerSettings['llm']['purpose_models']>

function modelsOfProvider(llm: ServerSettings['llm'], p: Provider): string[] {
  return (
    (p === 'ollama'
      ? llm.ollama_models
      : p === 'gemini'
        ? llm.gemini_models
        : p === 'openai'
          ? llm.openai_models
          : llm.claude_models) ?? []
  )
}

function defaultModelOfProvider(llm: ServerSettings['llm'], p: Provider): string {
  return (
    (p === 'ollama'
      ? llm.ollama_model
      : p === 'gemini'
        ? llm.gemini_model || llm.default_gemini_model
        : p === 'openai'
          ? llm.openai_model || llm.default_openai_model
          : llm.claude_model || llm.default_claude_model) ?? ''
  )
}

const AI_FEATURES: { id: ToggleablePurpose; label: string; description: string }[] = [
  {
    id: 'why',
    label: 'Why this?',
    description: 'Personalized fit note explaining why a film matches your taste.',
  },
  {
    id: 'watchability',
    label: 'Family watchability',
    description: 'Content advisories and family viewing score in movie popups.',
  },
  {
    id: 'reception',
    label: 'What people say',
    description:
      'Spoiler-free AI audience reception summary in movie popups (falls back to TMDb reviews when off).',
  },
  {
    id: 'themes',
    label: 'Themes note',
    description: 'Themes and values notes for child profiles.',
  },
  {
    id: 'remakes',
    label: 'Remakes',
    description: 'AI fallback for finding remakes and originals when Wikidata has none.',
  },
  {
    id: 'clash',
    label: 'Opinion clash',
    description: 'Hypotheses when your rating differs sharply from IMDb.',
  },
  {
    id: 'ask',
    label: 'Ask',
    description: 'Natural-language film search and feed questions.',
  },
  {
    id: 'suggestions',
    label: 'Feed ideas',
    description: 'AI review and extra film suggestions during feed builds.',
  },
  {
    id: 'persona',
    label: 'Taste summary',
    description: 'Written taste profile generated from your ratings.',
  },
  {
    id: 'moods',
    label: 'Mood tags',
    description: 'Mood classification for films in your feed.',
  },
]

const PROVIDER_LABELS: Record<Provider, string> = {
  ollama: 'Ollama (local)',
  gemini: 'Gemini (Google)',
  openai: 'OpenAI-compatible',
  claude: 'Claude (Anthropic)',
}
const ORDINALS = ['1st', '2nd', '3rd', '4th']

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
  subsection = 'ai-writing',
}: {
  me: Me
  settings: ServerSettings
  subsection?: string
}) {
  if (subsection === 'ai-activity') {
    return <LlmActivity />
  }
  return (
    <View style={tw`gap-6`}>
      <LlmSection me={me} settings={settings} />
      <AutoAnalyzeSection me={me} settings={settings} />
      <AiFeaturesSection me={me} settings={settings} />
    </View>
  )
}

function LlmSection({ me, settings }: { me: Me; settings: ServerSettings }) {
  const queryClient = useQueryClient()
  const { openUrl } = usePlatform()
  const llm = settings.llm
  const modelOf = (p: Provider) =>
    (p === 'ollama' ? llm.ollama_model : p === 'gemini' ? llm.gemini_model : p === 'openai' ? llm.openai_model : llm.claude_model) ?? ''
  const defaultModelOf = (p: Provider) =>
    p === 'gemini'
      ? llm.default_gemini_model
      : p === 'openai'
        ? llm.default_openai_model
        : p === 'claude'
          ? llm.default_claude_model
          : ''
  const [provider, setProvider] = useState<Provider>(
    (['gemini', 'ollama', 'openai', 'claude'] as const).find((p) => !llm.order.includes(p)) ?? llm.order[0],
  )
  const [ollamaUrl, setOllamaUrl] = useState(llm.ollama_url ?? '')
  const [ollamaSearchKey, setOllamaSearchKey] = useState('')
  const [clearOllamaSearchKey, setClearOllamaSearchKey] = useState(false)
  const [ollamaSearxngUrl, setOllamaSearxngUrl] = useState(llm.ollama_searxng_url ?? '')
  const [openaiUrl, setOpenaiUrl] = useState(llm.openai_base_url ?? llm.default_openai_url)
  const [model, setModel] = useState(modelsOfProvider(llm, provider).length > 0 ? '' : modelOf(provider))
  const [geminiKey, setGeminiKey] = useState('')
  const [openaiKey, setOpenaiKey] = useState('')
  const [claudeKey, setClaudeKey] = useState('')
  const saved = (data: ServerSettings) => {
    queryClient.setQueryData(['settings'], data)
    queryClient.invalidateQueries({ queryKey: ['persona'] })
  }
  const savedModels = modelsOfProvider(llm, provider)
  const trimmedModel = model.trim()
  const isAddingNewModel = savedModels.length > 0 && trimmedModel.length > 0 && !savedModels.includes(trimmedModel)
  const save = useMutation({
    mutationFn: async () => {
      const isOllama = provider === 'ollama'
      const effectiveModel = trimmedModel || (savedModels.length > 0 ? modelOf(provider) : '')
      const { data, error } = await api.PUT('/api/v1/settings/llm', {
        body: {
          provider,
          model: effectiveModel || null,
          set_as_default: !isAddingNewModel,
          ollama_url: isOllama ? ollamaUrl : null,
          ollama_web_search_api_key: isOllama ? ollamaSearchKey || null : null,
          clear_ollama_web_search_api_key: isOllama ? clearOllamaSearchKey : false,
          ollama_searxng_url: isOllama ? ollamaSearxngUrl : null,
          gemini_api_key: provider === 'gemini' ? geminiKey || null : null,
          openai_base_url: provider === 'openai' ? openaiUrl || null : null,
          openai_api_key: provider === 'openai' ? openaiKey || null : null,
          claude_api_key: provider === 'claude' ? claudeKey || null : null,
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => {
      saved(data)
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
    mutationFn: async (action: { setDefault: string } | { remove: string }) => {
      const { data, error } =
        'setDefault' in action
          ? await api.PUT('/api/v1/settings/llm/{provider}/default-model', {
              params: { path: { provider } },
              body: { model: action.setDefault },
            })
          : await api.DELETE('/api/v1/settings/llm/{provider}/models', {
              params: { path: { provider }, query: { model: action.remove } },
            })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: saved,
  })
  const choose = (value: Provider) => {
    setProvider(value)
    setModel(modelsOfProvider(llm, value).length > 0 ? '' : modelOf(value))
    save.reset()
    manageModel.reset()
  }
  const inUse = llm.order.includes(provider)
  const savedOpenaiUrl = (llm.openai_base_url ?? llm.default_openai_url).trim().replace(/\/+$/, '')
  const currentOpenaiUrl = openaiUrl.trim().replace(/\/+$/, '')
  const isOpenRouter = currentOpenaiUrl.toLowerCase().includes('openrouter.ai')
  const openaiKeySavedForUrl = llm.openai_configured && currentOpenaiUrl === savedOpenaiUrl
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
          AI writing
        </T>
        <OnBadge on={llm.order.length > 0}>
          {llm.order.length === 0 ? 'Off' : llm.order.map((p) => PROVIDER_LABELS[p].split(' ')[0]).join(' → ')}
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
                    <T style={tw`w-8 text-xs text-white/45`}>{ORDINALS[n]}</T>
                    <View style={tw`flex-1 flex-row flex-wrap items-center`}>
                      <T style={tw`text-sm text-white`}>
                        {PROVIDER_LABELS[p]} <T style={tw`text-sm text-white/45`}>· {modelOf(p) || defaultModelOf(p)}</T>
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
                        accessibilityLabel={`Move ${PROVIDER_LABELS[p]} up`}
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
                        accessibilityLabel={`Move ${PROVIDER_LABELS[p]} down`}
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
                      {llm.order.includes(p) && <T style={[tw`text-xs opacity-60`, selected ? tw`text-accent-strong` : tw`text-white/65`]}>{'  '}in use</T>}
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
                </T>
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
                      ? 'Enter another model ID to add it for this provider, or leave blank to update connection settings.'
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
            {savedModels.length > 0 && (
              <View style={tw`gap-2`}>
                <T style={tw`text-xs font-medium text-white/65`}>Saved models</T>
                <View style={tw`flex-row flex-wrap gap-2`}>
                  {savedModels.map((m) => {
                    const isDefault = m === (modelOf(provider) || defaultModelOf(provider))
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
            <Button style={tw`self-start`} onPress={submit} disabled={save.isPending || missingRequired}>
              {save.isPending
                ? 'Testing…'
                : isAddingNewModel
                  ? 'Test and add model'
                  : inUse
                    ? 'Test and save'
                    : 'Test and add'}
            </Button>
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
        <T style={tw`mt-3 text-xs text-amber-300/80`}>Configure an AI provider above before automatic analysis can run.</T>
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
      label: `${PROVIDER_LABELS[p].split(' ')[0]} · ${m}`,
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
          const selectOptions = [
            { value: '', label: 'Default (follow order)' },
            ...(overrideMissing && override
              ? [
                  {
                    value: overrideKey,
                    label: `${PROVIDER_LABELS[override.provider].split(' ')[0]} · ${override.model} (inactive)`,
                  },
                ]
              : []),
            ...modelOptions,
          ]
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
                  <T style={tw`text-sm font-medium text-white`}>{feature.label}</T>
                  <T style={tw`mt-0.5 text-xs text-white/55`}>{feature.description}</T>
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
                          {PROVIDER_LABELS[override.provider].split(' ')[0]} · {override.model}
                        </T>
                      </View>
                    )}
                    <OnBadge on={enabled}>{enabled ? 'On' : 'Off'}</OnBadge>
                  </View>
                )}
              </View>
              {me.is_admin && (modelOptions.length > 0 || override) && (
                <Select
                  label={`Model for ${feature.label}`}
                  value={overrideKey}
                  options={selectOptions}
                  onChange={(v) => selectModel(feature.id, v)}
                  disabled={!enabled || save.isPending}
                  style={tw`py-1.5`}
                  textStyle={tw`text-xs`}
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
