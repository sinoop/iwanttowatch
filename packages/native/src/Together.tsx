import type { ChildProfile, GroupItem, GuestProfile, Me, TogetherOptions, VoteSessionOut } from '@iwanttowatch/api-client'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { api, copyToClipboard, errorMessage, facts, serverUrl, useCapabilities, useChildren, useRadarrBatchSync, useRadarrShortlist, useServerSettings, watchOnQuery, type WatchOn } from './api'
import { pickFile, uploadMultipart, type PickedFile } from './files'
import { Link } from './nav'
import { usePlatform } from './platform'
import { QrCode } from './QrCode'
import { PlatformFilter, WatchBadges } from './Streaming'
import { MultiSelectBar, SelectModeButton, SelectionCheckboxOverlay, useMultiSelect } from './MultiSelect'
import { PassAndPlayDialog } from './PassAndPlay'
import TitleDialog, { AssignToChildButton, BookmarkIcon, Chips, DownloadIcon, ImdbBadge, MatchBadge } from './TitleDialog'
import { colors, tw } from './tw'
import { Button, CHEVRON_DOWN, Dialog, ErrorText, Field, Grid, Icon, Poster, Select, T, Tap } from './ui'

const chip = (selected: boolean) => [
  tw`flex-row items-center gap-1.5 self-start rounded-full border px-3 py-1`,
  selected ? tw`border-accent bg-accent/15` : tw`border-white/10`,
]
const chipText = (selected: boolean) => [tw`text-sm`, selected ? tw`text-accent-strong` : tw`text-white/65`]

export default function Together({ me }: { me: Me }) {
  const settings = useServerSettings()
  const capabilities = useCapabilities().data
  const children = useChildren(!me.is_child)
  const options = useQuery({
    queryKey: ['together', 'options'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/together')
      if (error) throw new Error(errorMessage(error))
      return data
    },
  })
  // Who's watching, as "user:1" / "guest:3"; everyone at home until changed.
  const [chosen, setChosen] = useState<Set<string> | null>(null)
  const [watchOn, setWatchOn] = useState<WatchOn>('anywhere')
  const [shortlistOnly, setShortlistOnly] = useState(false)
  const [open, setOpen] = useState<number | null>(null)
  const [passAndPlayOpen, setPassAndPlayOpen] = useState(false)

  const radarrShortlist = useRadarrShortlist(
    'group',
    shortlistOnly && capabilities?.radarr !== false && !!settings.data?.radarr.configured && !me.is_child
  )
  const batchSync = useRadarrBatchSync()

  const household = options.data?.household ?? []
  const guests = options.data?.guests ?? []
  const everyoneHome = new Set(household.map((p) => `user:${p.id}`))
  const selected = chosen ?? everyoneHome
  const users = household.filter((p) => selected.has(`user:${p.id}`)).map((p) => p.id)
  const guestIds = guests.filter((g) => selected.has(`guest:${g.id}`)).map((g) => g.id)
  const toggle = (key: string) => {
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    setChosen(next)
  }
  const wholeHousehold = household.length > 0 && household.every((p) => selected.has(`user:${p.id}`))

  const picks = useQuery({
    queryKey: ['together', 'picks', users, guestIds, watchOn, shortlistOnly],
    enabled: options.isSuccess && users.length + guestIds.length > 0,
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/together/picks', {
        params: {
          query: { users, guests: guestIds, ...watchOnQuery(watchOn), shortlist: shortlistOnly || undefined },
        },
      })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    placeholderData: (previous) => previous,
  })
  const queryClient = useQueryClient()
  const shortlist = useMutation({
    mutationFn: async ({ tmdbId, save }: { tmdbId: number; save: boolean }) => {
      const params = { params: { path: { tmdb_id: tmdbId } } }
      const { error } = save
        ? await api.PUT('/api/v1/together/shortlist/{tmdb_id}', params)
        : await api.DELETE('/api/v1/together/shortlist/{tmdb_id}', params)
      if (error) throw new Error(errorMessage(error))
    },
    onMutate: ({ tmdbId, save }) => {
      type PicksPage = NonNullable<typeof picks.data>
      queryClient.setQueriesData<PicksPage>({ queryKey: ['together', 'picks'] }, (old) => {
        if (!old) return old
        const hadSaved = old.items.some((i) => i.tmdb_id === tmdbId && i.shortlisted_by !== null)
        const delta = save && !hadSaved ? 1 : !save && hadSaved ? -1 : 0
        return {
          ...old,
          shortlist_count: Math.max(0, old.shortlist_count + delta),
          items: old.items.map((item) =>
            item.tmdb_id === tmdbId
              ? { ...item, shortlisted_by: save ? me.display_name : null }
              : item,
          ),
        }
      })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['together', 'picks'] }),
  })

  const groupItems = picks.data?.items ?? []
  const multi = useMultiSelect(groupItems.map((item) => item.tmdb_id))
  const allShortlisted =
    multi.selectedIds.length > 0 &&
    multi.selectedIds.every(
      (id) => groupItems.find((item) => item.tmdb_id === id)?.shortlisted_by !== null,
    )

  return (
    <View>
      <T accessibilityRole="header" style={tw`text-2xl font-semibold`}>
        Watch together
      </T>
      <T style={tw`mt-1 max-w-2xl text-white/60`}>
        Pick who’s watching. iWantToWatch looks for films none of you has seen that everyone is likely to enjoy,
        on your Jellyfin server or your streaming services.
      </T>

      <View style={tw`mt-6 flex-row flex-wrap items-center gap-2.5`}>
        <WatchersDropdown
          meId={me.id}
          household={household}
          guests={guests}
          selected={selected}
          wholeHousehold={wholeHousehold}
          onToggle={toggle}
          onToggleHousehold={() => {
            const next = new Set(selected)
            for (const key of everyoneHome) {
              if (wholeHousehold) next.delete(key)
              else next.add(key)
            }
            setChosen(next)
          }}
        />
        {!me.is_child && <AddFriend onAdded={(g) => setChosen(new Set([...selected, `guest:${g.id}`]))} />}
        {picks.data && (
          <>
            <PlatformFilter platforms={picks.data.platforms} value={watchOn} onChange={setWatchOn} />
            <Select
              label="Group shortlist"
              value={shortlistOnly ? 'only' : 'all'}
              options={[
                { value: 'all', label: 'All group picks' },
                { value: 'only', label: `Group shortlist (${picks.data.shortlist_count})` },
              ]}
              onChange={(v) => setShortlistOnly(v === 'only')}
              style={[tw`py-1.5`, shortlistOnly ? tw`border-accent/60 bg-accent/10` : tw`border-white/10 bg-black/30`]}
              textStyle={shortlistOnly ? tw`text-accent-strong` : tw`text-white/80`}
            />
            {groupItems.length > 0 && (
              <>
                <Tap
                  onPress={() => setPassAndPlayOpen(true)}
                  accessibilityLabel="Pass and play group voting on this device"
                  style={tw`flex-row items-center gap-1.5 rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5`}
                  activeStyle={tw`bg-accent/20`}
                >
                  <T style={tw`text-xs font-semibold text-accent-strong`}>Pass & Play</T>
                </Tap>
                <SelectModeButton
                  selecting={multi.selecting}
                  count={multi.selectedIds.length}
                  onToggle={multi.toggleSelecting}
                />
              </>
            )}
            {shortlistOnly && radarrShortlist.data?.configured && (
              <>
                {radarrShortlist.data.to_request_count > 0 && (
                  <Tap
                    disabled={batchSync.isPending}
                    onPress={() => batchSync.mutate({ scope: 'group' })}
                    accessibilityLabel="Batch request unstreamable group shortlisted films to Radarr"
                    style={tw`flex-row items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5`}
                    activeStyle={tw`bg-sky-500/20`}
                  >
                    <DownloadIcon size={14} color="#bae6fd" />
                    <T style={tw`text-xs font-medium text-sky-200`}>
                      {batchSync.isPending
                        ? 'Requesting…'
                        : `Download via Radarr (${radarrShortlist.data.to_request_count})`}
                    </T>
                  </Tap>
                )}
                {radarrShortlist.data.to_request_count === 0 && radarrShortlist.data.unstreamable_count > 0 && (
                  <View style={tw`flex-row items-center gap-1.5 rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5`}>
                    {radarrShortlist.data.downloading_count > 0 ? (
                      <T style={tw`text-xs text-white/60`}>
                        <T style={tw`text-xs text-amber-400`}>⏳</T> {radarrShortlist.data.downloading_count} downloading in Radarr
                      </T>
                    ) : (
                      <T style={tw`text-xs text-white/60`}>
                        <T style={tw`text-xs text-emerald-400`}>✓</T> Radarr synced
                      </T>
                    )}
                  </View>
                )}
                {batchSync.data && (
                  <T style={tw`text-xs text-emerald-400`}>✓ Queued {batchSync.data.requested_count} film(s)</T>
                )}
              </>
            )}
          </>
        )}
      </View>

      <MultiSelectBar
        selecting={multi.selecting}
        selectedIds={multi.selectedIds}
        allVisibleSelected={multi.allVisibleSelected}
        allShortlisted={allShortlisted}
        shortlistScope="group"
        isChild={me.is_child}
        onToggleSelectAll={multi.toggleSelectAll}
        onClear={multi.clearSelection}
        onClose={multi.exitSelection}
      />

      {!me.is_child && capabilities?.guest_vote_links !== false && <GuestVote users={users} />}

      {(options.error || picks.error || shortlist.error || batchSync.error) && (
        <ErrorText style={tw`mt-6`}>{(options.error ?? picks.error ?? shortlist.error ?? batchSync.error)?.message}</ErrorText>
      )}
      {users.length + guestIds.length === 0 ? (
        <Empty>Pick at least one person.</Empty>
      ) : picks.isPending ? (
        <T style={tw`mt-6 text-sm text-white/50`}>Finding films for everyone…</T>
      ) : picks.data?.items.length === 0 && shortlistOnly && picks.data.shortlist_count === 0 ? (
        <Empty>
          Nothing on the group shortlist yet. Anyone at home can save a film with the bookmark on a card here, to
          choose from together later.
        </Empty>
      ) : picks.data?.items.length === 0 ? (
        <Empty>
          No picks yet. Each person’s films come from their{' '}
          <Link to="/" style={tw`text-sm text-accent`}>
            Discover
          </Link>{' '}
          feed, so it needs to be built first
          {Array.isArray(watchOn)
            ? ', and the films must be on the platforms you chose'
            : watchOn === 'anywhere'
              ? ', and the films must be on your Jellyfin server or services'
              : watchOn === 'unavailable'
                ? ', and the films must be unavailable to you'
                : ''}
          .
        </Empty>
      ) : (
        <View accessibilityLabel="Group picks">
          <Grid cols={{ base: 2, sm: 3, lg: 4 }} gap={16} rowGap={24} style={tw`mt-6`}>
            {(picks.data?.items ?? []).map((item) => (
              <GroupCard
                key={item.tmdb_id}
                item={item}
                childProfiles={me.is_child ? [] : (children.data ?? [])}
                onOpen={() => setOpen(item.tmdb_id)}
                onShortlist={() => shortlist.mutate({ tmdbId: item.tmdb_id, save: item.shortlisted_by === null })}
                busy={shortlist.isPending && shortlist.variables.tmdbId === item.tmdb_id}
                selecting={multi.selecting}
                selected={multi.selected.has(item.tmdb_id)}
                onToggleSelect={multi.toggleItem}
                onLongPressSelect={multi.enterAndSelect}
              />
            ))}
          </Grid>
        </View>
      )}

      <PassAndPlayDialog
        visible={passAndPlayOpen}
        onClose={() => setPassAndPlayOpen(false)}
        candidates={groupItems}
        defaultPlayers={[
          ...household.filter((p) => selected.has(`user:${p.id}`)).map((p) => p.name),
          ...guests.filter((g) => selected.has(`guest:${g.id}`)).map((g) => g.name),
        ]}
        onOpenTitle={(tmdbId) => {
          setPassAndPlayOpen(false)
          setOpen(tmdbId)
        }}
      />
      <TitleDialog tmdbId={open} onClose={() => setOpen(null)} />
    </View>
  )
}

/** A link guests open on their phone to vote on the picks, and the votes so far. */
function GuestVote({ users }: { users: number[] }) {
  const queryClient = useQueryClient()
  const vote = useQuery({
    queryKey: ['together', 'vote'],
    queryFn: async () => {
      const { data, error } = await api.GET('/api/v1/together/vote')
      if (error) throw new Error(errorMessage(error))
      return data ?? null
    },
    // Votes arrive while guests are on their phones.
    refetchInterval: (query) => (query.state.data ? 5000 : false),
  })
  const start = useMutation({
    mutationFn: async () => {
      const { data, error } = await api.POST('/api/v1/together/vote', { body: { users } })
      if (error) throw new Error(errorMessage(error))
      return data
    },
    onSuccess: (data) => queryClient.setQueryData(['together', 'vote'], data),
  })
  const close = useMutation({
    mutationFn: () => api.DELETE('/api/v1/together/vote'),
    onSuccess: () => queryClient.setQueryData(['together', 'vote'], null),
  })
  const error = vote.error ?? start.error ?? close.error
  const session = vote.data

  return (
    <View style={tw`mt-6 rounded-xl border border-white/10 p-4`} accessibilityLabel="Guest vote">
      <View style={tw`flex-row flex-wrap items-center justify-between gap-3`}>
        <View style={tw`shrink`}>
          <T accessibilityRole="header" style={tw`text-sm font-medium`}>
            Guest vote
          </T>
          <T style={tw`mt-0.5 max-w-2xl text-xs text-white/50`}>
            {session
              ? `Open until ${new Date(session.expires_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. Closing it deletes guests’ names and votes.`
              : 'Friends without an account vote on these picks from their phone: yes, maybe, or no. They see posters and where films stream, nothing about anyone’s taste. The link ends after 24 hours or when you close it.'}
          </T>
        </View>
        {session ? (
          <Button variant="ghost" style={tw`border border-white/10`} onPress={() => close.mutate()} disabled={close.isPending}>
            Close vote
          </Button>
        ) : (
          <Button onPress={() => start.mutate()} disabled={start.isPending || users.length === 0 || vote.isPending}>
            {start.isPending ? 'Starting…' : 'Start a guest vote'}
          </Button>
        )}
      </View>
      {error && <ErrorText style={tw`mt-3`}>{error.message}</ErrorText>}
      {session && <VoteResults session={session} />}
    </View>
  )
}

// Rows of the tally shown before "Show all".
const TALLY_ROWS = 8

function VoteResults({ session }: { session: VoteSessionOut }) {
  const { openUrl } = usePlatform()
  const link = `${serverUrl()}/vote/${session.token}`
  const [copied, setCopied] = useState(false)
  const [all, setAll] = useState(false)
  const shown = all ? session.films : session.films.slice(0, TALLY_ROWS)
  return (
    <View style={tw`mt-4 flex-col gap-5 sm:flex-row`}>
      <View style={tw`shrink-0`}>
        <View accessibilityLabel={`QR code for ${link}`} style={tw`size-36 rounded-lg bg-white p-1.5`}>
          <QrCode value={link} size={132} />
        </View>
        <View style={tw`mt-2 w-36 flex-col gap-1.5`}>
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
          <T accessibilityRole="link" onPress={() => void openUrl(link)} style={tw`text-center text-xs text-accent`}>
            Open the guest page
          </T>
        </View>
      </View>
      <View style={tw`min-w-0 flex-1`}>
        <T style={tw`text-sm text-white/70`}>
          {session.voters.length === 0
            ? 'No guests yet. Show them the QR code or send the link.'
            : `${session.voters.length} voting: ${session.voters.join(', ')}`}
        </T>
        <View style={tw`mt-3 gap-1.5`} accessibilityLabel="Votes so far, best first">
          {shown.map((film) => {
            const faded = film.score === null ? tw`text-white/35` : null
            return (
              <View key={film.tmdb_id} style={tw`flex-row flex-wrap items-baseline gap-x-2`}>
                <T style={[tw`w-10 shrink-0 text-right text-sm font-medium`, { fontVariant: ['tabular-nums'] }, faded]}>
                  {film.score === null ? '–' : `${film.score}%`}
                </T>
                <T numberOfLines={1} style={[tw`min-w-0 flex-1 text-sm`, faded]}>
                  {film.title} {film.year && <T style={tw`text-sm text-white/40`}>({film.year})</T>}
                  {film.added && <T style={tw`text-xs text-white/40`}>{'  '}added by a guest</T>}
                </T>
                <T style={[tw`text-xs text-white/50`, faded]}>
                  {[
                    film.tally.yes.length && `✓ ${film.tally.yes.join(', ')}`,
                    film.tally.maybe.length && `? ${film.tally.maybe.join(', ')}`,
                    film.tally.no.length && `✗ ${film.tally.no.join(', ')}`,
                    film.tally.seen.length && `seen by ${film.tally.seen.join(', ')}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </T>
              </View>
            )
          })}
        </View>
        {session.films.length > TALLY_ROWS && (
          <Tap onPress={() => setAll(!all)} style={tw`mt-2 self-start rounded`}>
            <T style={tw`text-xs text-accent`}>{all ? 'Show fewer' : `Show all ${session.films.length}`}</T>
          </Tap>
        )}
        <T style={tw`mt-2 text-xs text-white/40`}>
          Each film’s score averages the votes (yes 100%, maybe 50%, no 0%) with the household’s match counted as one more
          voter. Films a guest has seen go to the end.
        </T>
      </View>
    </View>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <View style={tw`mt-6 rounded-xl border border-dashed border-white/15 p-6`}>
      <T style={tw`text-sm text-white/60`}>{children}</T>
    </View>
  )
}

function GroupCard({
  item,
  childProfiles,
  onOpen,
  onShortlist,
  busy,
  selecting,
  selected,
  onToggleSelect,
  onLongPressSelect,
}: {
  item: GroupItem
  childProfiles: ChildProfile[]
  onOpen: () => void
  onShortlist: () => void
  busy: boolean
  selecting: boolean
  selected: boolean
  onToggleSelect: (tmdbId: number) => void
  onLongPressSelect: (tmdbId: number) => void
}) {
  const saved = item.shortlisted_by !== null
  return (
    <View style={tw`flex-col`}>
      <Tap
        onPress={() => (selecting ? onToggleSelect(item.tmdb_id) : onOpen())}
        onLongPress={() => onLongPressSelect(item.tmdb_id)}
        style={tw.style(
          'relative overflow-hidden rounded-lg',
          selecting && selected && 'border-2 border-accent',
        )}
        accessibilityLabel={
          selecting
            ? `${selected ? 'Deselect' : 'Select'} ${item.title}`
            : `${item.title}, ${item.match}% for the group${item.imdb ? `, IMDb ${item.imdb.rating.toFixed(1)}` : ''}`
        }
      >
        <Poster path={item.poster_path} title={item.title} />
        {selecting ? (
          <SelectionCheckboxOverlay selected={selected} />
        ) : (
          <View style={tw`absolute top-2 left-2 flex-row items-center gap-1.5`}>
            <MatchBadge match={item.match} style={tw`shadow-lg`} />
            {item.imdb && <ImdbBadge imdb={item.imdb} style={tw`shadow-lg`} />}
          </View>
        )}
      </Tap>
      {!selecting && (
        <View style={tw`mt-1.5 flex-row items-center gap-1`}>
          <Tap
            accessibilityLabel={saved ? 'Remove from the group shortlist' : 'Add to the group shortlist'}
            accessibilityState={{ selected: saved, disabled: busy }}
            disabled={busy}
            onPress={onShortlist}
            style={[tw`size-8 items-center justify-center rounded-full`, saved && tw`bg-accent/15`]}
            activeStyle={saved ? undefined : tw`bg-white/10`}
          >
            <BookmarkIcon filled={saved} color={saved ? colors.accentStrong : 'rgba(255,255,255,0.45)'} />
          </Tap>
          <AssignToChildButton
            compact
            tmdbId={item.tmdb_id}
            title={item.title}
            assigned={item.assigned_children ?? []}
            childProfiles={childProfiles}
          />
          {saved && (
            <T numberOfLines={1} style={tw`shrink text-xs text-white/50`}>
              Added by {item.shortlisted_by}
            </T>
          )}
        </View>
      )}
      <T accessibilityRole="header" style={tw`mt-1 text-sm leading-snug font-medium`}>
        {item.title}
      </T>
      <T style={tw`text-xs text-white/50`}>{facts(item).join(' · ')}</T>
      <WatchBadges availability={item.availability} />
      <View style={tw`mt-2 flex-row flex-wrap gap-1`} accessibilityLabel="Match for each person">
        {item.matches.map((m) => (
          <View key={m.key} style={[tw`rounded px-1.5 py-0.5`, m.match >= 60 ? tw`bg-white/8` : tw`bg-red-500/15`]}>
            <T style={[tw`text-[11px] leading-4`, m.match >= 60 ? tw`text-white/75` : tw`text-red-200`]}>
              {m.name} {m.match}%
            </T>
          </View>
        ))}
      </View>
      <Chips genres={item.genres} moods={item.moods} max={3} style={tw`mt-2`} />
      {item.reasons[0] && (
        <T numberOfLines={2} style={tw`mt-1.5 text-xs text-white/50`}>
          {item.reasons[0]}
        </T>
      )}
    </View>
  )
}

const CHECK = '✓'

function WatchersDropdown({
  meId,
  household,
  guests,
  selected,
  wholeHousehold,
  onToggle,
  onToggleHousehold,
}: {
  meId: number
  household: TogetherOptions['household']
  guests: GuestProfile[]
  selected: Set<string>
  wholeHousehold: boolean
  onToggle: (key: string) => void
  onToggleHousehold: () => void
}) {
  const [open, setOpen] = useState(false)

  const activeWatchers = [
    ...household.filter((p) => selected.has(`user:${p.id}`)).map((p) => ({ key: `user:${p.id}`, name: p.name })),
    ...guests.filter((g) => selected.has(`guest:${g.id}`)).map((g) => ({ key: `guest:${g.id}`, name: g.name })),
  ]
  const label =
    activeWatchers.length === 0
      ? 'No one selected'
      : wholeHousehold && activeWatchers.length === household.length
        ? 'Household'
        : activeWatchers.length <= 2
          ? activeWatchers.map((w) => w.name).join(', ')
          : `${activeWatchers.length} watching`

  return (
    <>
      <Tap
        accessibilityLabel={`Who’s watching: ${label}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((v) => !v)}
        style={tw`flex-row items-center gap-2 rounded-lg border border-white/10 bg-black/30 px-3 py-1.5`}
      >
        {activeWatchers.length > 0 && (
          <View style={tw`flex-row items-center`} importantForAccessibility="no-hide-descendants">
            {activeWatchers.slice(0, 4).map((w, i) => (
              <View
                key={w.key}
                style={[
                  tw`size-6 items-center justify-center rounded-full border-2 border-[#0c0e13] bg-[#463417]`,
                  i > 0 && { marginLeft: -10 },
                ]}
              >
                <T style={tw`text-[10px] font-bold text-accent-strong`}>{w.name.slice(0, 1).toUpperCase()}</T>
              </View>
            ))}
            {activeWatchers.length > 4 && (
              <View style={[tw`size-6 items-center justify-center rounded-full border-2 border-[#0c0e13] bg-[#303134]`, { marginLeft: -10 }]}>
                <T style={tw`text-[10px] font-medium text-white/85`}>+{activeWatchers.length - 4}</T>
              </View>
            )}
          </View>
        )}
        <T style={tw`text-sm text-white/85`}>{label}</T>
        <Icon d={CHEVRON_DOWN} size={16} color="rgba(255,255,255,0.5)" />
      </Tap>
      <Dialog visible={open} onClose={() => setOpen(false)} maxWidth={256} label="Who's watching">
        <View style={tw`bg-menu p-1.5`}>
          {household.length > 1 && (
            <>
              <Tap
                accessibilityRole="checkbox"
                accessibilityState={{ checked: wholeHousehold }}
                onPress={onToggleHousehold}
                style={[tw`flex-row items-center justify-between rounded-lg px-2.5 py-1.5`, wholeHousehold && tw`bg-accent/15`]}
                activeStyle={wholeHousehold ? undefined : tw`bg-white/5`}
              >
                <T style={[tw`text-sm`, wholeHousehold ? tw`text-accent-strong` : tw`text-white/75`]}>Household</T>
                {wholeHousehold && <T style={tw`text-sm text-accent-strong`}>{CHECK}</T>}
              </Tap>
              <View style={tw`my-1 border-t border-white/10`} />
            </>
          )}
          {household.map((p) => {
            const on = selected.has(`user:${p.id}`)
            const text = on ? tw`text-accent-strong` : tw`text-white/75`
            return (
              <Tap
                key={p.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                onPress={() => onToggle(`user:${p.id}`)}
                style={[tw`flex-row items-center gap-2 rounded-lg px-2.5 py-1.5`, on && tw`bg-accent/15`]}
                activeStyle={on ? undefined : tw`bg-white/5`}
              >
                <T numberOfLines={1} style={[tw`min-w-0 flex-1 text-sm`, text]}>
                  {p.id === meId ? `${p.name} (you)` : p.name}
                </T>
                {p.max_certificate && <T style={[tw`text-xs opacity-60`, text]}>{p.max_certificate}</T>}
                {on && <T style={[tw`text-sm`, text]}>{CHECK}</T>}
              </Tap>
            )
          })}
          {guests.length > 0 && <View style={tw`my-1 border-t border-white/10`} />}
          {guests.map((g) => (
            <GuestRow key={g.id} guest={g} selected={selected.has(`guest:${g.id}`)} onToggle={() => onToggle(`guest:${g.id}`)} />
          ))}
        </View>
      </Dialog>
    </>
  )
}

function GuestRow({ guest, selected, onToggle }: { guest: GuestProfile; selected: boolean; onToggle: () => void }) {
  const queryClient = useQueryClient()
  const remove = useMutation({
    mutationFn: () => api.DELETE('/api/v1/guests/{guest_id}', { params: { path: { guest_id: guest.id } } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['together'] }),
  })
  const text = selected ? tw`text-accent-strong` : tw`text-white/75`
  return (
    <View style={tw`flex-row items-center gap-1`}>
      <Tap
        accessibilityRole="checkbox"
        accessibilityState={{ checked: selected }}
        onPress={onToggle}
        accessibilityHint={
          guest.error
            ? `Last refresh failed: ${guest.error}`
            : guest.from_card
              ? `Friend, ${guest.ratings} ratings from a taste card added ${new Date(guest.fetched_at).toLocaleDateString()}; ask for a new card to update it`
              : `Friend, ${guest.ratings} ratings shared`
        }
        style={[tw`min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-2.5 py-1.5`, selected && tw`bg-accent/15`]}
        activeStyle={selected ? undefined : tw`bg-white/5`}
      >
        <T numberOfLines={1} style={[tw`min-w-0 flex-1 text-sm`, text]}>
          {guest.name}
        </T>
        <T style={[tw`text-xs opacity-60`, text]}>{guest.from_card ? 'card' : 'friend'}</T>
        {selected && <T style={[tw`text-sm`, text]}>{CHECK}</T>}
      </Tap>
      <Tap
        accessibilityLabel={`Remove ${guest.name}`}
        onPress={() => remove.mutate()}
        disabled={remove.isPending}
        style={tw`rounded-lg px-2 py-1`}
        activeStyle={tw`bg-white/10`}
      >
        <T style={tw`text-xs text-white/50`}>×</T>
      </Tap>
    </View>
  )
}

function AddFriend({ onAdded }: { onAdded: (guest: GuestProfile) => void }) {
  const queryClient = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [by, setBy] = useState<'card' | 'link'>('card')
  const [name, setName] = useState('')
  const [link, setLink] = useState('')
  const [card, setCard] = useState<{ file: PickedFile; name: string } | null>(null)
  const add = useMutation({
    mutationFn: async () => {
      if (by === 'link') {
        const { data, error } = await api.POST('/api/v1/guests', { body: { name, link: link.trim() } })
        if (error) throw new Error(errorMessage(error))
        return data
      }
      return await uploadMultipart<GuestProfile>('/api/v1/guests/card', { name, file: card!.file })
    },
    onSuccess: (guest) => {
      queryClient.setQueryData<TogetherOptions>(['together', 'options'], (old) =>
        old && { ...old, guests: [...old.guests, guest] },
      )
      onAdded(guest)
      setAdding(false)
      setName('')
      setLink('')
      setCard(null)
    },
  })
  // The web form's required fields.
  const complete = name.trim() !== '' && (by === 'card' ? card !== null : link.trim() !== '')
  const submit = () => {
    if (complete) add.mutate()
  }
  if (!adding) {
    return (
      <Tap onPress={() => setAdding(true)} style={[chip(false), tw`border-dashed`]} activeStyle={tw`border-white/25`}>
        <T style={chipText(false)}>+ Add a friend</T>
      </Tap>
    )
  }
  return (
    <View style={tw`mt-2 w-full max-w-xl gap-3 rounded-xl border border-white/10 p-4`}>
      <T style={tw`text-sm text-white/60`}>
        Ask a friend on another iWantToWatch server to send their taste card or share link (Settings → My Profile →
        Share your taste).
      </T>
      <View style={tw`flex-row gap-2`} accessibilityRole="radiogroup" accessibilityLabel="How your friend shares">
        {(
          [
            ['card', 'Taste card file'],
            ['link', 'Share link'],
          ] as const
        ).map(([value, label]) => (
          <Tap
            key={value}
            accessibilityRole="radio"
            accessibilityState={{ checked: by === value }}
            onPress={() => setBy(value)}
            style={chip(by === value)}
            activeStyle={by === value ? undefined : tw`border-white/25`}
          >
            <T style={chipText(by === value)}>{label}</T>
          </Tap>
        ))}
      </View>
      <T style={tw`text-xs text-white/45`}>
        {by === 'card'
          ? 'Works from any home network. It doesn’t update itself; ask for a new card when they’ve rated more.'
          : 'Stays up to date, but only if this server can reach theirs, such as through a domain or Tailscale.'}
      </T>
      <Field label="Name" value={name} onChangeText={setName} maxLength={64} />
      {by === 'card' ? (
        <View>
          <T style={tw`mb-1.5 text-sm font-medium text-white/80`}>Taste card</T>
          <View style={tw`flex-row items-center gap-3`}>
            <Tap
              accessibilityLabel="Taste card"
              onPress={() => {
                void pickFile(['application/json']).then((picked) => {
                  if (picked) setCard(picked)
                })
              }}
              style={tw`rounded-lg border border-white/10 bg-white/5 px-3 py-1.5`}
              activeStyle={tw`bg-white/10`}
            >
              <T style={tw`text-sm text-white/80`}>Choose file</T>
            </Tap>
            <T numberOfLines={1} style={tw`shrink text-sm text-white/70`}>
              {card?.name ?? 'No file chosen'}
            </T>
          </View>
        </View>
      ) : (
        <Field
          label="Share link"
          value={link}
          onChangeText={setLink}
          placeholder="https://…/api/v1/shared/…"
          keyboardType="url"
          onSubmitEditing={submit}
        />
      )}
      {add.error && <ErrorText>{add.error.message}</ErrorText>}
      <View style={tw`flex-row gap-2`}>
        <Button onPress={submit} disabled={add.isPending || !complete}>
          {add.isPending ? 'Adding…' : 'Add friend'}
        </Button>
        <Button variant="ghost" onPress={() => setAdding(false)}>
          Cancel
        </Button>
      </View>
    </View>
  )
}
