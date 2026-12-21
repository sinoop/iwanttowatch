import type { ChildProfile, InviteOut, Me } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { TextInput, View } from 'react-native'
import { api, copyToClipboard, errorMessage, serverUrl } from '../api'
import { tw } from '../tw'
import { Button, ErrorText, Field, T } from '../ui'

const CURRENT_YEAR = new Date().getFullYear()

export function HouseholdSettings({ me, subsection = 'invites' }: { me: Me; subsection?: string }) {
  if (subsection === 'invites' && me.is_admin) {
    return <HouseholdInvites />
  }
  return <ChildProfilesSection me={me} />
}

function HouseholdInvites() {
  const queryClient = useQueryClient()
  const invites = useQuery({
    queryKey: ['invites'],
    queryFn: async () => (await api.GET('/api/v1/invites')).data ?? [],
  })
  const [name, setName] = useState('')
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/invites', { body: { name: name.trim() || null } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: () => {
      setName('')
      queryClient.invalidateQueries({ queryKey: ['invites'] })
    },
  })
  const submit = () => {
    if (!create.isPending) create.mutate()
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Household invites
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Invite someone to set up their own account, with their own ratings and picks. Each link works once, for a week.
        People with a Jellyfin account on this server can sign in with it instead.
      </T>
      {invites.data && invites.data.length > 0 && (
        <View style={tw`mt-4 border-t border-b border-white/10`}>
          {invites.data.map((invite, i) => (
            <InviteRow key={invite.id} invite={invite} first={i === 0} />
          ))}
        </View>
      )}
      <View style={tw`mt-4 flex-row flex-wrap items-end gap-3`}>
        <Field
          style={tw`min-w-44 flex-1`}
          label="Who is it for? (optional)"
          value={name}
          onChangeText={setName}
          maxLength={128}
          placeholder="e.g. Asha"
          autoCapitalize="words"
          onSubmitEditing={submit}
        />
        <Button onPress={submit} disabled={create.isPending}>
          {create.isPending ? 'Creating…' : 'Create invite link'}
        </Button>
      </View>
      {create.error && <ErrorText style={tw`mt-3`}>{create.error.message}</ErrorText>}
    </View>
  )
}

function InviteRow({ invite, first }: { invite: InviteOut; first: boolean }) {
  const queryClient = useQueryClient()
  const [copied, setCopied] = useState(false)
  const link = `${serverUrl()}/invite/${invite.token}`
  const revoke = useMutation({
    mutationFn: async () => {
      await api.DELETE('/api/v1/invites/{invite_id}', { params: { path: { invite_id: invite.id } } })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['invites'] }),
  })
  const expires = new Date(invite.expires_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

  return (
    <View style={[tw`flex-row flex-wrap items-center gap-x-3 gap-y-2 py-3`, !first && tw`border-t border-white/10`]}>
      <View style={tw`min-w-0 flex-1`}>
        <T style={tw`text-sm font-medium text-white`}>{invite.name ?? 'Anyone with the link'}</T>
        <T numberOfLines={1} style={tw`text-xs text-white/45`}>
          Until {expires} · {link}
        </T>
      </View>
      <Button
        variant="ghost"
        style={tw`border border-white/10 px-2 py-1`}
        textStyle={tw`text-xs`}
        onPress={() => {
          void copyToClipboard(link).then((ok) => {
            if (ok) setCopied(true)
          })
        }}
      >
        {copied ? 'Link copied' : 'Copy link'}
      </Button>
      <Button
        variant="ghost"
        style={tw`px-2 py-1`}
        textStyle={tw`text-xs text-white/60`}
        onPress={() => revoke.mutate()}
        disabled={revoke.isPending}
      >
        Revoke
      </Button>
    </View>
  )
}

function ChildProfilesSection({ me }: { me: Me }) {
  const queryClient = useQueryClient()
  const children = useQuery({
    queryKey: ['children'],
    queryFn: async () => (await api.GET('/api/v1/children')).data ?? [],
  })
  const currentYear = CURRENT_YEAR
  const [name, setName] = useState('')
  const [birthYear, setBirthYear] = useState(String(currentYear - 8))

  const refresh = () => {
    for (const key of ['children', 'together']) queryClient.invalidateQueries({ queryKey: [key] })
  }
  const parsedYear = Number(birthYear)
  const validYear = Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= currentYear
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/children', {
        body: { name: name.trim(), birth_year: parsedYear },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: () => {
      setName('')
      refresh()
    },
  })
  const submit = () => {
    if (name.trim() && validYear && !create.isPending) create.mutate()
  }

  return (
    <View style={tw`rounded-xl border border-white/10 p-5`}>
      <T accessibilityRole="header" style={tw`font-semibold text-white`}>
        Child profiles
      </T>
      <T style={tw`mt-2 text-sm text-white/60`}>
        Create a household profile for each child with their birth year. Their birth year sets the default certificate
        filter for {me.region} on Discover (and in Watch together groups that include them), and any adult in the household
        can switch to a child profile or assign films to them.
      </T>
      {children.data && children.data.length > 0 && (
        <View style={tw`mt-4 border-t border-b border-white/10`}>
          {children.data.map((child, i) => (
            <ChildRow key={child.id} child={child} currentYear={currentYear} onChanged={refresh} first={i === 0} />
          ))}
        </View>
      )}
      <View style={tw`mt-4 flex-row flex-wrap items-end gap-3`}>
        <Field
          style={tw`min-w-44 flex-1`}
          label="Child’s name"
          value={name}
          onChangeText={setName}
          maxLength={64}
          placeholder="e.g. Kabir"
          autoCapitalize="words"
          onSubmitEditing={submit}
        />
        <Field
          style={tw`w-32`}
          label="Birth year"
          keyboardType="number-pad"
          maxLength={4}
          value={birthYear}
          onChangeText={(v) => setBirthYear(v.replace(/[^0-9]/g, ''))}
          onSubmitEditing={submit}
        />
        <Button onPress={submit} disabled={create.isPending || !name.trim() || !validYear}>
          {create.isPending ? 'Adding…' : 'Add child'}
        </Button>
      </View>
      {create.error && <ErrorText style={tw`mt-3`}>{create.error.message}</ErrorText>}
    </View>
  )
}

function ChildRow({
  child,
  currentYear,
  onChanged,
  first,
}: {
  child: ChildProfile
  currentYear: number
  onChanged: () => void
  first: boolean
}) {
  const queryClient = useQueryClient()
  const [birthYear, setBirthYear] = useState(String(child.birth_year))
  const [focused, setFocused] = useState(false)
  const update = useMutation({
    mutationFn: async (birth_year: number) => {
      const { data, error } = await api.PUT('/api/v1/children/{child_id}', {
        params: { path: { child_id: child.id } },
        body: { name: child.name, birth_year },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: onChanged,
  })
  const switchTo = useMutation({
    mutationFn: async () =>
      (await api.POST('/api/v1/children/{child_id}/switch', { params: { path: { child_id: child.id } } })).data,
    onSuccess: (next) => {
      if (next) queryClient.setQueryData(['me'], next)
      for (const key of ['feed', 'ratings', 'persona', 'together', 'title']) {
        queryClient.invalidateQueries({ queryKey: [key] })
      }
    },
  })
  const remove = useMutation({
    mutationFn: () => api.DELETE('/api/v1/children/{child_id}', { params: { path: { child_id: child.id } } }),
    onSuccess: onChanged,
  })
  const saveYear = (value: string) => {
    setBirthYear(value)
    const parsed = Number(value)
    if (Number.isInteger(parsed) && parsed >= 1900 && parsed <= currentYear && parsed !== child.birth_year) {
      update.mutate(parsed)
    }
  }

  return (
    <View style={[tw`flex-row flex-wrap items-center justify-between gap-3 py-3`, !first && tw`border-t border-white/10`]}>
      <View style={tw`flex-row items-center gap-2`}>
        <T style={tw`text-sm font-medium text-white`}>{child.name}</T>
        {child.max_certificate && (
          <View style={tw`rounded bg-accent/15 px-1.5 py-0.5`}>
            <T style={tw`text-xs font-medium text-accent-strong`}>{child.max_certificate}</T>
          </View>
        )}
      </View>
      <View style={tw`flex-row flex-wrap items-center gap-2`}>
        <View style={tw`flex-row items-center gap-1.5`}>
          <T style={tw`text-xs text-white/60`}>Born</T>
          <TextInput
            keyboardType="number-pad"
            maxLength={4}
            accessibilityLabel={`Birth year for ${child.name}`}
            value={birthYear}
            onChangeText={(v) => saveYear(v.replace(/[^0-9]/g, ''))}
            editable={!update.isPending}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            style={[
              tw`w-20 rounded-lg border border-white/10 bg-[#11141b] px-2 py-1 text-xs text-white`,
              focused && tw`border-accent`,
            ]}
          />
        </View>
        <Button
          variant="ghost"
          style={tw`border border-white/10 px-2.5 py-1`}
          textStyle={tw`text-xs`}
          onPress={() => switchTo.mutate()}
          disabled={switchTo.isPending}
        >
          Switch
        </Button>
        <Button
          variant="ghost"
          style={tw`px-2.5 py-1`}
          textStyle={tw`text-xs text-white/60`}
          onPress={() => remove.mutate()}
          disabled={remove.isPending}
        >
          Remove
        </Button>
      </View>
    </View>
  )
}
