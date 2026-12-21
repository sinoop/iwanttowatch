import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, errorMessage, serverUrl } from './api'
import { usePlatform } from './platform'
import { tw } from './tw'
import { AuthCard, Button, ErrorText, Field, T } from './ui'

/** The page a new household member opens from an admin's invite link. */
export default function Invite({ token }: { token: string }) {
  const queryClient = useQueryClient()
  const { openUrl } = usePlatform()
  const invite = useQuery({
    queryKey: ['invite', token],
    queryFn: async () => {
      const { data, error, response } = await api.GET('/api/v1/invites/{token}', {
        params: { path: { token } },
      })
      if (response.status === 404) return null
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  const [displayName, setDisplayName] = useState<string | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const name = displayName ?? invite.data?.name ?? ''
  const accept = useMutation({
    mutationFn: async () => {
      const { error } = await api.POST('/api/v1/invites/{token}/accept', {
        params: { path: { token } },
        body: { username, display_name: name.trim(), password },
      })
      if (error) throw new Error(errorMessage(error))
    },
    // Reloading the signed-in user opens the app as the new member.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  })
  // The web form's required fields.
  const complete = name.trim() !== '' && username !== '' && password !== ''
  const submit = () => {
    if (complete) accept.mutate()
  }
  const signIn = () => void openUrl(`${serverUrl()}/`)

  if (invite.isPending) return null
  return (
    <AuthCard>
      {invite.error ? (
        <ErrorText>{invite.error.message}</ErrorText>
      ) : !invite.data ? (
        <>
          <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
            This invite has expired
          </T>
          <T style={tw`mt-2 text-sm text-white/55`}>
            It was used already, revoked, or is more than a week old. Ask whoever sent it for a new
            link, or{' '}
            <T accessibilityRole="link" style={tw`text-sm text-accent`} onPress={signIn}>
              sign in
            </T>{' '}
            if you have an account.
          </T>
        </>
      ) : (
        <>
          <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
            {invite.data.invited_by} invited you
          </T>
          <T style={tw`mt-1 text-sm text-white/55`}>
            Set up your iWantToWatch account to get film picks that match your taste.
            {invite.data.jellyfin_login && (
              <>
                {' '}
                Have a Jellyfin account on this server?{' '}
                <T accessibilityRole="link" style={tw`text-sm text-accent`} onPress={signIn}>
                  Sign in with it
                </T>{' '}
                instead.
              </>
            )}
          </T>
          <View style={tw`mt-6 gap-4`}>
            <Field
              label="Your name"
              value={name}
              onChangeText={setDisplayName}
              maxLength={128}
              autoFocus={!name}
              autoCapitalize="words"
            />
            <Field
              label="Username"
              hint="Letters, numbers, dots, dashes, and underscores."
              autoComplete="username"
              value={username}
              onChangeText={setUsername}
              maxLength={64}
              autoFocus={!!name}
            />
            <Field
              label="Password"
              hint="At least 8 characters."
              secureTextEntry
              autoComplete="new-password"
              value={password}
              onChangeText={setPassword}
              onSubmitEditing={submit}
              returnKeyType="go"
            />
            {accept.error && <ErrorText>{accept.error.message}</ErrorText>}
            <Button style={tw`w-full`} onPress={submit} disabled={accept.isPending || !complete}>
              {accept.isPending ? 'Setting up…' : 'Create account'}
            </Button>
          </View>
        </>
      )}
    </AuthCard>
  )
}
