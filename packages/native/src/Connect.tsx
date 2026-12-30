import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { View } from 'react-native'
import { usePlatform } from './platform'
import { useServer } from './server'
import { tw } from './tw'
import { AuthCard, Button, ErrorText, Field, T } from './ui'

/** First screen of the apps: run standalone on this device (mobile) or connect to a household server. */
export default function Connect({ defaultUrl = '' }: { defaultUrl?: string }) {
  const server = useServer()
  const { isTv } = usePlatform()
  const [url, setUrl] = useState(defaultUrl)
  const connect = useMutation({ mutationFn: () => server.connect(url) })
  const startLocal = useMutation({ mutationFn: () => server.connectLocal() })

  return (
    <AuthCard>
      {server.canUseLocal && (
        <View style={tw`mb-6 rounded-xl border border-accent/30 bg-accent/10 p-4`}>
          <T accessibilityRole="header" style={tw`text-lg font-semibold text-white`}>
            Use on this device (no server)
          </T>
          <T style={tw`mt-1 text-sm text-white/65`}>
            Keep your ratings, taste engine, and streaming recommendations privately on your phone with just a free TMDb
            API key. You can export and move to a self-hosted server anytime.
          </T>
          {startLocal.error && <ErrorText style={tw`mt-3`}>{startLocal.error.message}</ErrorText>}
          <Button
            style={tw`mt-4 w-full`}
            disabled={startLocal.isPending || connect.isPending}
            onPress={() => startLocal.mutate()}
          >
            {startLocal.isPending ? 'Starting local engine…' : 'Start on this device'}
          </Button>
        </View>
      )}

      {server.canUseLocal && (
        <View style={tw`mb-6 flex-row items-center gap-3`}>
          <View style={tw`h-px flex-1 bg-white/10`} />
          <T style={tw`text-xs font-medium tracking-wide text-white/40 uppercase`}>or connect to a server</T>
          <View style={tw`h-px flex-1 bg-white/10`} />
        </View>
      )}

      <T accessibilityRole="header" style={tw`text-xl font-semibold`}>
        Connect to your server
      </T>
      <T style={tw`mt-1 text-sm text-white/55`}>
        {isTv
          ? 'Enter the address of your self-hosted iWantToWatch server on your home network or Tailscale, such as http://192.168.1.20:8080.'
          : 'Enter the address you open iWantToWatch at in a browser, such as http://192.168.1.20:8080 or your Tailscale name.'}
      </T>
      <View style={tw`mt-5 gap-4`}>
        <Field
          label="Server address"
          value={url}
          onChangeText={setUrl}
          placeholder="http://192.168.1.20:8080"
          keyboardType="url"
          autoFocus={!server.canUseLocal}
          onSubmitEditing={() => connect.mutate()}
          returnKeyType="go"
        />
        {connect.error && <ErrorText>{connect.error.message}</ErrorText>}
        <Button
          variant={server.canUseLocal ? 'ghost' : 'primary'}
          style={[tw`w-full`, server.canUseLocal && tw`border border-white/15`]}
          disabled={connect.isPending || startLocal.isPending || !url.trim()}
          onPress={() => connect.mutate()}
        >
          {connect.isPending ? 'Connecting…' : 'Connect'}
        </Button>
      </View>
    </AuthCard>
  )
}
