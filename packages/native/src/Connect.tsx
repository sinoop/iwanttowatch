import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { useServer } from './server'
import { tw } from './tw'
import { AuthCard, Button, ErrorText, Field, T } from './ui'

/** First screen of the apps: the address of the household's iWantToWatch server. */
export default function Connect({ defaultUrl = '' }: { defaultUrl?: string }) {
  const server = useServer()
  const [url, setUrl] = useState(defaultUrl)
  const connect = useMutation({ mutationFn: () => server.connect(url) })

  return (
    <AuthCard>
      <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
        Connect to your server
      </T>
      <T style={tw`mt-1 text-sm text-white/55`}>
        Enter the address you open iWantToWatch at in a browser, such as http://192.168.1.20:8080 or your Tailscale name.
      </T>
      <View style={tw`mt-6 gap-4`}>
        <Field
          label="Server address"
          value={url}
          onChangeText={setUrl}
          placeholder="http://192.168.1.20:8080"
          keyboardType="url"
          autoFocus
          onSubmitEditing={() => connect.mutate()}
          returnKeyType="go"
        />
        {connect.error && <ErrorText>{connect.error.message}</ErrorText>}
        <Button style={tw`w-full`} disabled={connect.isPending || !url.trim()} onPress={() => connect.mutate()}>
          {connect.isPending ? 'Connecting…' : 'Connect'}
        </Button>
      </View>
    </AuthCard>
  )
}
