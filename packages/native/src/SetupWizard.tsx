import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, errorMessage } from './api'
import { languageName, regionName } from './intl'
import { useServer } from './server'
import { tw } from './tw'
import { AuthCard, Button, ErrorText, Field, Select, T, Tap } from './ui'

const REGIONS = ['IN', 'US', 'GB', 'CA', 'AU', 'AE', 'SG', 'MY', 'DE', 'FR', 'JP', 'KR']
const LANGUAGES = ['ml', 'en', 'hi', 'ta', 'te', 'kn', 'bn', 'mr', 'ko', 'ja', 'fr', 'es', 'it', 'zh']

export default function SetupWizard() {
  const queryClient = useQueryClient()
  const server = useServer()
  const [step, setStep] = useState<1 | 2>(1)
  const [account, setAccount] = useState({ display_name: '', username: '', password: '', confirm: '' })
  const [region, setRegion] = useState('IN')
  const [languages, setLanguages] = useState<string[]>([])

  const setup = useMutation({
    mutationFn: async () => {
      const { confirm: _, ...admin } = account
      const { data, error } = await api.POST('/api/v1/setup', {
        body: { ...admin, region, languages },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (me) => {
      queryClient.setQueryData(['me'], me)
      queryClient.setQueryData(['setup'], { complete: true, jellyfin_login: false })
    },
  })

  const passwordsDiffer = account.confirm !== '' && account.confirm !== account.password
  const step1Invalid =
    !account.display_name.trim() || !account.username.trim() || account.password.length < 8 || passwordsDiffer
  const toggleLanguage = (code: string) =>
    setLanguages((current) =>
      current.includes(code) ? current.filter((c) => c !== code) : [...current, code],
    )

  return (
    <AuthCard>
      <T style={tw`text-xs font-medium tracking-wide text-accent uppercase`}>Step {step} of 2</T>
      {step === 1 ? (
        <View style={tw`mt-2 gap-4`}>
          <View>
            <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
              Create the admin account
            </T>
            <T style={tw`mt-1 text-sm text-white/55`}>
              This account manages the server. Household members can sign in with Jellyfin later.
            </T>
          </View>
          <Field
            label="Your name"
            autoCapitalize="words"
            value={account.display_name}
            onChangeText={(v) => setAccount({ ...account, display_name: v })}
            autoFocus
          />
          <Field
            label="Username"
            autoComplete="username"
            value={account.username}
            onChangeText={(v) => setAccount({ ...account, username: v })}
          />
          <Field
            label="Password"
            secureTextEntry
            autoComplete="new-password"
            hint="At least 8 characters."
            value={account.password}
            onChangeText={(v) => setAccount({ ...account, password: v })}
          />
          <Field
            label="Confirm password"
            secureTextEntry
            autoComplete="new-password"
            value={account.confirm}
            onChangeText={(v) => setAccount({ ...account, confirm: v })}
          />
          {passwordsDiffer && <ErrorText>Passwords don’t match.</ErrorText>}
          <Button style={tw`w-full`} disabled={step1Invalid} onPress={() => setStep(2)}>
            Continue
          </Button>
        </View>
      ) : (
        <View style={tw`mt-2 gap-5`}>
          <View>
            <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
              Where and what do you watch?
            </T>
            <T style={tw`mt-1 text-sm text-white/55`}>
              Your region decides which streaming catalogues apply. Languages keep regional cinema in
              your recommendations. You can change both later.
            </T>
          </View>
          <View>
            <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>Region</T>
            <Select
              label="Region"
              value={region}
              options={REGIONS.map((code) => ({ value: code, label: regionName(code) }))}
              onChange={setRegion}
            />
          </View>
          <View>
            <T style={tw`mb-2 text-sm font-medium text-white/80`}>Languages you watch</T>
            <View style={tw`flex-row flex-wrap gap-2`}>
              {LANGUAGES.map((code) => {
                const selected = languages.includes(code)
                return (
                  <Tap
                    key={code}
                    accessibilityState={{ selected }}
                    onPress={() => toggleLanguage(code)}
                    style={[
                      tw`rounded-full border px-3 py-1`,
                      selected ? tw`border-accent bg-accent/15` : tw`border-white/10`,
                    ]}
                  >
                    <T style={[tw`text-sm`, selected ? tw`text-accent-strong` : tw`text-white/65`]}>
                      {languageName(code)}
                    </T>
                  </Tap>
                )
              })}
            </View>
          </View>
          {setup.error && <ErrorText>{setup.error.message}</ErrorText>}
          <View style={tw`flex-row gap-2`}>
            <Button variant="ghost" onPress={() => setStep(1)}>
              Back
            </Button>
            <Button style={tw`flex-1`} disabled={setup.isPending} onPress={() => setup.mutate()}>
              {setup.isPending ? 'Setting up…' : 'Finish setup'}
            </Button>
          </View>
        </View>
      )}
      <T style={tw`mt-6 text-center text-xs text-white/40`}>
        Connected to {server.url}.{' '}
        <T style={tw`text-xs text-accent`} onPress={() => void server.disconnect()}>
          Change server
        </T>
      </T>
    </AuthCard>
  )
}
