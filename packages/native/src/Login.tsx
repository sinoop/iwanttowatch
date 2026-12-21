import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { api, errorMessage } from './api'
import { useServer } from './server'
import { tw } from './tw'
import { AuthCard, Button, ErrorText, Field, T } from './ui'

export default function Login() {
  const queryClient = useQueryClient()
  const server = useServer()
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: async () => (await api.GET('/api/v1/setup')).data ?? null,
  })
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const login = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/auth/login', {
        body: { username, password },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (me) => queryClient.setQueryData(['me'], me),
  })

  return (
    <AuthCard>
      <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
        Sign in
      </T>
      <T style={tw`mt-1 text-sm text-white/55`}>
        {setup.data?.jellyfin_login
          ? 'Use your iWantToWatch account, or your Jellyfin username and password.'
          : 'Welcome back. Your next favourite film is waiting.'}
      </T>
      <View style={tw`mt-6 gap-4`}>
        <Field label="Username" autoComplete="username" value={username} onChangeText={setUsername} autoFocus />
        <Field
          label="Password"
          secureTextEntry
          autoComplete="current-password"
          value={password}
          onChangeText={setPassword}
          onSubmitEditing={() => login.mutate()}
          returnKeyType="go"
        />
        {login.error && <ErrorText>{login.error.message}</ErrorText>}
        <Button style={tw`w-full`} disabled={login.isPending || !username || !password} onPress={() => login.mutate()}>
          {login.isPending ? 'Signing in…' : 'Sign in'}
        </Button>
      </View>
      <T style={tw`mt-6 text-center text-xs text-white/40`}>
        Connected to {server.url}.{' '}
        <T style={tw`text-xs text-accent`} onPress={() => void server.disconnect()}>
          Change server
        </T>
      </T>
    </AuthCard>
  )
}
