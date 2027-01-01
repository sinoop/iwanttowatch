import type { Capabilities, Me } from '@iwanttowatch/api-client'
import { useEffect } from 'react'
import { View } from 'react-native'
import { useCapabilities, useServerSettings } from './api'
import { Link, useNavigate, useParams } from './nav'
import { AiSettings } from './settings/AiSettings'
import { DeclutterSettings } from './settings/DeclutterSettings'
import { HouseholdSettings } from './settings/HouseholdSettings'
import { ImportExportSettings } from './settings/ImportExportSettings'
import { IntegrationsSettings } from './settings/IntegrationsSettings'
import { ProfileSettings } from './settings/ProfileSettings'
import { SettingsLayout } from './settings/SettingsLayout'
import { SystemSettings } from './settings/SystemSettings'
import { SETTINGS_SECTIONS, defaultPathForSection, isSectionVisible, visibleSubpages } from './settings/settingsCatalog'
import { StreamingAlertsCard, StreamingSettings } from './Streaming'
import { tw } from './tw'
import { T } from './ui'

/** Where the web app renders <Navigate replace>: the path to redirect to, or null to render the page. */
function redirectFor(me: Me, section: string, subsection: string | undefined, capabilities?: Capabilities): string | null {
  if (section === 'radar') {
    return me.is_admin && capabilities?.radarr !== false ? '/settings/integrations/radarr' : '/settings/profile/languages'
  }
  const sectionMeta = SETTINGS_SECTIONS.find((s) => s.id === section)
  if (!sectionMeta) return '/settings/profile/languages'
  const opts = { isAdmin: me.is_admin, isChild: me.is_child, capabilities }
  if (!isSectionVisible(sectionMeta, opts)) return '/settings/profile/languages'
  const subs = visibleSubpages(sectionMeta, opts)
  const activeSub = subsection ? subs.find((s) => s.id === subsection) : undefined
  if (subs.length > 0 && !activeSub) return defaultPathForSection(sectionMeta, opts)
  if (subs.length === 0 && subsection) return `/settings/${sectionMeta.id}`
  return null
}

export default function Settings({ me }: { me: Me }) {
  const { section = 'profile', subsection } = useParams()
  const navigate = useNavigate()
  const settings = useServerSettings()
  const capabilities = useCapabilities().data

  const redirect = redirectFor(me, section, subsection, capabilities)
  useEffect(() => {
    if (redirect) navigate(redirect, { replace: true })
  }, [redirect, navigate])

  const sectionMeta = SETTINGS_SECTIONS.find((s) => s.id === section)
  if (redirect || !sectionMeta) return null

  const opts = { isAdmin: me.is_admin, isChild: me.is_child, capabilities }
  const subs = visibleSubpages(sectionMeta, opts)
  const activeSub = subsection ? subs.find((s) => s.id === subsection) : undefined

  const pageTitle = activeSub ? activeSub.label : sectionMeta.title
  const pageParent = activeSub ? sectionMeta.title : undefined
  const pageDescription = activeSub ? activeSub.description : sectionMeta.description

  return (
    <SettingsLayout parentTitle={pageParent} title={pageTitle} description={pageDescription}>
      {sectionMeta.id === 'profile' && <ProfileSettings me={me} subsection={activeSub?.id} />}
      {sectionMeta.id === 'imports' && <ImportExportSettings subsection={activeSub?.id} />}
      {sectionMeta.id === 'streaming' && (
        <>
          {settings.data?.tmdb_configured ? (
            <View style={tw`-mt-6`}>
              <StreamingSettings me={me} />
            </View>
          ) : (
            <View style={tw`rounded-xl border border-dashed border-white/15 p-6`}>
              <T style={tw`text-sm text-white/60`}>Streaming availability requires a connected TMDb API key.</T>
              {me.is_admin && (
                <T style={tw`mt-2 text-sm text-white/60`}>
                  <Link to="/settings/integrations/tmdb" style={tw`text-sm text-accent`}>
                    Connect TMDb in Integrations →
                  </Link>
                </T>
              )}
            </View>
          )}
          <StreamingAlertsCard />
        </>
      )}
      {sectionMeta.id === 'household' && <HouseholdSettings me={me} subsection={activeSub?.id} />}
      {sectionMeta.id === 'integrations' && settings.data && (
        <IntegrationsSettings me={me} settings={settings.data} subsection={activeSub?.id} />
      )}
      {sectionMeta.id === 'ai' && settings.data && <AiSettings me={me} settings={settings.data} subsection={activeSub?.id} />}
      {sectionMeta.id === 'declutter' && <DeclutterSettings />}
      {sectionMeta.id === 'system' && settings.data && <SystemSettings settings={settings.data} subsection={activeSub?.id} />}
    </SettingsLayout>
  )
}
